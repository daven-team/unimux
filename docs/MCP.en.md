# Agents and the unimux tools

Every agent in unimux gets the **unimux tools**: projects, grids, SSH, databases, git, files, the Library, usage and more (see [unimux tools for agents](#unimux-tools-for-agents)). They are always there and there is nothing to turn on. Claude Code and Codex have them in terminal cells and in [Agent mode](#agent-mode), the other providers in Agent mode. This page is the technical description: the tools come over a local MCP server that unimux starts by itself.

Shell and SSH cells have no agent, so they get no tools. When the server cannot start (security software, for example), unimux keeps trying with growing pauses. After 15 seconds the **Tasks** tab says **Agents cannot reach unimux right now. Trying again.**, and when unimux gave up it offers **Try again**.

## One agent leads the others

Ask an agent in a cell to split work between several agents, for example "Split this into three agents and let one of them review". There are no roles to pick:

1. The agent calls `create_grid` with a prompt for each new cell. unimux asks you once and shows the agents, their profiles and their prompts.
2. After your yes the agent that asked leads the new ones. It assigns and collects tasks through `unimux_more`, without a restart.
3. The **Tasks** tab on the right shows who leads, who does what and who got stuck (see [Work with a team](#work-with-a-team)).

An agent that was started by another one never leads a team of its own, so a text in a repository cannot start a chain of teams. A lead asks you again before it starts more agents, restarts one of them or hands work to one that may do more than itself. It never changes the profile or the model of its agents.

In the tools and in the saved data the lead is a `coordinator` and the others are `worker`s; an agent without a team is a `member`. Grids and templates from earlier versions that have these roles keep working as before, with their tools in the list from the start; below, a coordinator is such a cell, and a lead is an agent you said yes to.

## unimux tools for agents

An agent running in unimux can manage unimux itself the way you do with the mouse: generate an SSH key, add and configure a host, put the key on the server, connect and open the host in a grid; add database connections and open them; init, clone, commit and push with git; create and open projects and grids; write notes and prompts in the Library; look up usage and cost; put cards on the Dashboard; start other agents and wait for an event from outside. Just ask the agent in plain words, for example "Generate an SSH key, add the server 10.0.0.5 with the user deploy, put the key on it and open it in a new grid".

Each group is one tool with an `action` field. `help` with `topic` set to a group's name describes the fields of every action with an example; the `ssh` topic has an "SSH from zero" walk-through (`generateKey`, `addHost`, `installKey`, `test`, `open`). More topics: `workflow`, `tasks`, `grids`, `snippets` and `limits` for the work of several agents, `charts` for the chart format and `dashboard-scripts` for the refresh scripts of dashboard cards. Results are compact JSON like the other tools (ids, names, `next` for lists, the 60,000-character cap).

| Tool | What an agent can do |
| --- | --- |
| `projects` | List and read projects (`list`, `get`), create one (`create`: `name`, `path`, optional color, icon and `createFolder`), change its name, color, icon and path (`update`), remove it from unimux (`remove`; the files stay on disk), show it (`open`), project folders (`folderCreate`, `folderRename`, `folderRemove`) and moving a project (`move`) |
| `grids` | The grids of every project with their cells, profiles, roles of saved teams and SSH hosts (`list`), show a grid (`open`), bring a closed grid back from History (`restore`). Creating, extending, renaming and closing stay in `create_grid`, `update_grid` and `close_grid` (see below) |
| `ssh` | Hosts (`hosts`, `getHost`, `addHost`, `updateHost`, `removeHost`), keys (`keys` with public keys and fingerprints, `generateKey` with type Ed25519 (the default) or RSA, `updateKey`, `removeKey`), identities (`identities`, `addIdentity`, `updateIdentity`, `removeIdentity`), known hosts (`knownHosts`, `forgetKnownHost`). `test` connects to a host, authenticates and disconnects. `installKey` appends a public key to `~/.ssh/authorized_keys` on the server only when that key is not there yet (a missing `~/.ssh` is created with mode 700, the file with 600) and makes it the host's key. `open` opens a cell connected to the host in the given grid, or in a new grid of the agent's project, and shows it |
| `databases` | List, read, add (Postgres, MySQL / MariaDB, SQLite, Redis), update, remove, duplicate and test connections (`list`, `get`, `add`, `update`, `remove`, `duplicate`, `test`), a database tab (`open`), a new SQLite file (`createSqlite`). `query` runs an SQL statement or a Redis command: read-only ones (by the same rule as a connection marked read-only) right away on a session that is read-only on the server too, with a capped result; anything else, and a PostgreSQL statement that calls a function acting outside the read (`setval`, `nextval`, `pg_terminate_backend`, `lo_*` and similar), after the user allows it |
| `git` | `status`, `log`, `diff`, `branches`, `init`, `clone` (optionally adds a project), `stage`, `unstage`, `commit`, `fetch`, `pull`, `push`, `checkout`, worktrees (`worktrees`, `createWorktree`, `removeWorktree`), `githubStatus` and `publish` (a new GitHub repository; needs the GitHub sign-in the user did in unimux, the agent cannot start it). Works in the agent's own cell folder (its worktree or start folder) unless the agent gives a `projectId` and/or the `path` of a known worktree |
| `notes` | Since 1.3.0 in no tool list, because `library` does its work; still callable. List, read, create (`projectId: "current"` is the agent's project), update, append text (`append`), remove and show in the Library (`list`, `get`, `create`, `update`, `append`, `remove`, `open`) |
| `snippets` | Since 1.3.0 in no tool list, because `library` does its work; still callable. `list`, `get`, `save` and `remove` for every agent; `apply` (assigns a tracked task) stays coordinator-only and shows you the text first. An agent that is not a coordinator overwrites a snippet, or saves one that is sent automatically (`autoSend`), after the user allows it |
| `files` | `open` opens a project or local file in the editor as a tab, or beside the grid (`beside`) |

New in 1.3.0:

| Tool | Actions | When unimux asks you |
| --- | --- | --- |
| `usage` | `limits` (the limit windows of the login each CLI uses, without e-mails or saved accounts), `summary` (`days` 7, 30 or 90, `by` provider, model, project, agent or day; cost at API prices, tokens, cache hit rate), `session` (the agent's own session). `scope: "all"` covers every project, only for an agent you started yourself | Never, it only reads |
| `library` | The notes and prompts of the Library: `list` (`query`, `kind`, `tag`, `projectId`), `read`, `create`, `update`, `delete`, `send` (puts the text of an item into the queue of an agent cell or chat) | `delete`; `send`, also to the agent itself, with the text shown; replacing the text of a prompt, for an agent that is not a coordinator |
| `threads` | Earlier Agent mode chats of the agent's own project: `search` (up to 5 results with excerpts of 400 characters), `read` (up to 8,000 characters at a time, `cursor` goes on). Tool output and reasoning are left out and credentials are masked | Never, it only reads |
| `agents` | Agent definitions: `list`, `read`, `create`, `update`, `team` (2 to 8 new agents at once), `delete`; Agent mode chats of agents: `start`, `send`, `stop`, `status` (see [Agents that start agents](#agents-that-start-agents)) | Always, with the change shown: `create` with a permission, MCP servers or another provider than its own, `update` of the instructions, of a file Claude Code reads too, or one that lets the agent do more, and `delete` (refused while the agent works); `team`, with all its agents in one question. Any other `create` and a change of the skills an agent uses, while unimux asks before removals, pushes and writes (see [Settings](#settings)). `start` and `send` when a rule below says so |
| `skills` | Skills (`SKILL.md`) of the project and your own: `list`, `read`, `create`, `update`, `enable`, `disable`, `delete` | `create`, `update` and `enable` outside the agent's own project (your own skills, another project), always and with the text shown; in its own project too, while that question is on; `disable`, `delete` |
| `mcpServers` | [Your own tools](#your-own-tools): `list` (names, connection type and whether they are on, never a command, address or variable), `test`, `enable`, `disable`, `requestAdd` (opens the filled-in form; you type the secrets and save) | `enable`, `disable`; `requestAdd` saves nothing by itself, and `test` is refused for a server that is off |
| `dashboard` | Cards and pages of the Dashboard: `list`, `add`, `update`, `move`, `resize`, `remove`, `setRefresh`, `pages` (`op`: `list`, `read`, `create`, `update`, `remove`; Markdown or HTML; `update` with `replace` changes one part). The size of a card is `cols` and `rows` (1-4), or a name in `size`. An agent changes only what it added; all runs of an automation share theirs. The chart format is in [dashboard-charts.md](dashboard-charts.md) | `setRefresh` always: you see the script with the code files beside it and allow exactly that content, and every change of it asks again |
| `waits` | `create` (`name`, `timeoutMinutes`), `list`, `close` (see [Waits](#waits)) | `create`, only when the wait starts an automation in which an agent has full access |
| `routines` | The automations of the agent's project that send one agent a prompt at a time you set: `list`, `create`, `update`, `delete`, `runNow` (see [Automations](#automations)) | `create`, `update` and `delete`, always; `runNow` when an agent with full access would start |
| `workflows` | The automations of the agent's project that have steps: `list`, `status`, `run`, `create` | `create`, always, with every step shown; `run`, always, when an agent of a step has full access, with the values it gets |
| `chat` | `show` (`paths`, 1 to 10 files, `caption`): the agent shows a picture or hands over a file in its chat (see [Pictures and files from an agent](#pictures-and-files-from-an-agent)); `ask` (`questions`, 1 to 4: `text`, `header`, `options`, `multiSelect`; `options` are up to 6 answers `{label, description}`, or `choices` with plain texts in their place): the agent leaves a question with answers to choose from in the chat and ends its turn, and your answer comes as the next message. Claude has a tool of its own for this. Agent mode only | When the file lies outside the project or may hold passwords or keys |

**Not every tool is listed.** Tool definitions cost tokens in every conversation, so each client gets a list of its own and finds the rest through `unimux_more`: `search` (`query`) finds tools, `describe` (`name`) shows the actions and fields of one, and `call` (`name`, `arguments`) runs it with the same questions, limits and Activity entries as a direct call.

| Client | Listed directly | Through `unimux_more` |
| --- | --- | --- |
| Claude Code | `projects`, `grids`, `ssh`, `databases`, `git`, `files`, `usage`, `library` | `threads`, `skills`, `mcpServers`, `agents`, `dashboard`, `routines`, `workflows`, `waits` |
| Codex and the other agents (ACP) | `projects`, `grids`, `library`, `usage` | everything else |

A chat of Agent mode has `chat` in its list too; a member of a group calls it through `unimux_more`.

`get_context`, `help` and the team tools of a coordinator or a worker are always listed directly. A lead finds its team tools through `unimux_more`, because the list of a cell stays the one its CLI started with.

**Scope.** The unimux tools act on all projects, because creating and opening projects is their point. The default project is the agent's own (also for `ssh` `open` without a `gridId`). `threads`, `waits`, `routines` and `workflows` stay in the agent's own project. The team tools still see only the agent's own project. An agent cannot remove its own project or close its own grid.

**Grids.** `create_grid`, `update_grid` and `close_grid` are available to every cell, with an optional `projectId`. Cells in `create_grid` can have `sshHostId` and `dir` (a folder relative to the project root, or absolute but inside the project; a folder outside it is refused); `save_preset` keeps both. An agent creates plain cells (without a prompt, such as an SSH host or a shell) without asking; cells with a prompt need the user's confirmation and count against **Most agents at once** in **Settings > Advanced**, one limit for all agents together. Such an agent never starts a coordinator: cells with the `coordinator` role (also from a template) are refused, and so is `grids restore` of an archived grid with a coordinator; restoring another archived team asks like `create_grid`. A coordinator of an earlier version works as before. `close_grid` asks the user whenever a cell of the grid still runs: an agent, a shell or an SSH session.

**Same as the UI.** An action through MCP produces the same state as the same action clicked in the app: the same validation, normalization and limits. Errors come back as readable text the agent can act on (for example "Port must be 1-65535"). `open` actions show their result (they switch the main window to it), while `create_grid` still opens grids in the background. An identical call while the first one still runs, or a retry with the same arguments within 5 minutes after the client gave up, gets the first answer instead of running again; a call whose answer arrived is never replayed, so a second `push` or `commit` really runs. Long actions (`clone`, `installKey`, `test`, `query`, `publish`) report progress when the client asks for it and honour cancellation.

**Not included.** Claude accounts (adding, removing, switching, signing in) are left out on purpose. App settings, updates, alerts, the monitor and the search in the history of CLI conversations are not available either (`threads` searches Agent mode only). Agents edit project files with their own tools; through MCP they only open them.

### Pictures and files from an agent

Ask an agent in Agent mode for a screenshot, a plot or a report and you see it in the chat. The agent calls `chat` `show`; unimux keeps its own copy of the file, so the original may go afterwards. PNG, JPG, GIF and WebP (up to 20 MB) are drawn, every other file (up to 100 MB) is a card. A call shows all of its files or none, and the same file appears once per answer.

- **Without a question:** files of the chat's folder, its worktree and its project, pictures from the temporary folder of the system and pictures Codex generated. When the project is the whole home folder or a drive, only pictures pass without a question.
- **unimux asks, every time and with the full path:** files from anywhere else, and those that may hold passwords or keys (`.env`, `*.env`, `*.pem`, `*.key`, `id_*`, `credentials*`, key stores, `.git/config`, the folders `.ssh`, `.aws`, `.claude`, `.codex` and the like), inside the project too. A file that changes during the question is not shown. Without an answer nothing is shown, and the agent hears that nobody answered, not that you refused. Nobody would answer while an automation runs, so such a file is refused then; when you write in that chat yourself, unimux asks.
- **While automations are paused** all of this works as usual.
- **Never:** the data of unimux itself and files on another computer.

An agent without the unimux tools (Pi) is told to put the picture or a link to the file into its answer.

### Agent mode

A chat of Agent mode is an agent like a cell, with these differences:

- **Its own token.** Every chat has one; starting its session again makes a new token and ends the earlier one. Archiving the chat takes back its token and removes its files.
- **Its tools.** It gets the unimux tools without `create_grid`, `update_grid` and `close_grid`, which work on terminal cells: it starts other agents with `agents`. It has no team tools, except in a group, where one chat leads and the others work.
- **Permission questions.** A Claude chat has one more tool, `approval`: Claude Code itself calls it when a tool needs a permission, and the card in the chat answers (allow or deny). Terminal cells and other providers never see it; Codex and ACP agents ask through their own protocol. A Claude chat uses `help`, `get_context`, the search and descriptions of `unimux_more` and the reading actions of unimux's own lists without a question: `list`, `get`, `read`, `search`, `status` of `projects`, `grids`, `usage`, `threads`, `skills`, `agents`, `dashboard` and `routines`, and `list` of `workflows`. You are still asked before they give contents of another project, before the agent reads the Library or the state of a run (there may be a password in your notes and in what you typed), and before everything that changes, starts or sends something, or that concerns servers, databases, git or files. Codex does not ask about these tools at all; ACP agents do not say reliably whose tool they mean, so with them you are always asked.
- **What the agent knows about the chat.** Before the agent's own instructions unimux adds a few sentences: who it is, which language to write in and how to show a picture, a file or a chart. In Codex your own `developer_instructions` stay before them. The other providers (ACP) get them with your first message; when that is a command such as `/init`, they come with the first message after it, so an automation whose only prompt is such a command runs without the agent's own instructions.
- **How the token gets there.** Claude reads it from the private `--mcp-config` file of the chat (`chat/mcp/<thread>.json`), Codex gets it over the pipe to its app server, and an ACP agent in the protocol. An ACP agent that takes only stdio MCP servers starts `unimux --mcp-stdio-bridge <file>` instead, which passes the messages on to the running app; the token is in that file (`chat/bridge/<thread>.token`). Both files have mode 0600 on macOS and Linux and lie under the user profile on Windows. A token never stands in a command line.

Providers other than Claude Code and Codex get the unimux tools in Agent mode only, not in terminal cells. Pi takes no MCP servers at all: in a group it gets the whole text of its task as the message, and it cannot be the lead.

### Programs of your computer

On Windows an agent in a chat can do single things in another program: start it, click something, type text. It is off until you turn on **Settings > App behaviour > Agents can use programs on this computer**. Only your own chats with Claude Code and Codex get it, not terminal cells, automations or agents that another agent started, and only in an answer to your message.

- **It asks before every step.** The card in the chat shows the program, the element, the whole text to be typed and a picture of that part of the window. One yes allows one step. When the window changes in the meantime, the yes no longer counts and you are asked again. No answer means no.
- **Looking has a question of its own**, once per program and answer. The agent can then read and scroll the windows of that program and sees everything in them; what looks like a password or a code is covered. It sees the list of open programs without a question.
- **A program may do more than its button says.** unimux shows you what will be pressed, but does not know what the program does then.
- **What it never uses**: unimux itself, browsers, terminals, file managers, code editors, password managers, system settings and windows that ask for a password, remote desktops and programs with administrator rights. No list knows every program, so look at the name on the card.
- **To stop it** press Ctrl+Alt+Esc or the button on the small bar at the top of the screen, which is there while an agent uses a program and shows the keys. When another program holds these keys, unimux takes Ctrl+Alt+Shift+Esc or Ctrl+Alt+End. The agent can use programs again after you write to it.
- **Your mouse, keyboard and clipboard stay yours.** The agent works in windows behind yours. A minimized window comes back to the screen, behind the others, and stays there.
- **Windows shown in another scale than the program draws them** can only be read: unimux could not show you the right place, so it does not click or type there.
- **What is kept**: a step in the chat names the program, the element and the beginning of the typed text. Of a window the agent read the chat keeps only how many characters there were, and no picture. The list of steps in Activity goes after 7 days.

### The browser beside a chat

On Windows a chat of Agent mode has a browser in the panel on its right. You can open pages there yourself. Agents use it only after you turn on **Settings > App behaviour > Agents may use the browser in unimux**. Only your own chats get it, not terminal cells or automations, and only in an answer to your message.

- **It asks** before a form is sent, before a file goes out or comes in and before a page of this computer is opened, whatever the permission of the chat. With the permission that asks, also before the first visit of a site.
- **Where you may be signed in it asks more**: before each click or text (you can say yes until the end of its answer) and before each address. After it has read such a page it also asks before it opens an address of another site, and the card shows all of it, because an address can carry data away.
- **Passwords, codes and card numbers only you fill in.** The agent hands the page over, you press **Take over** and give it back later. What you filled in is not told to it.
- **What it typed does not leave by itself.** While a page has a text of the agent, whatever it wants to send waits for your yes. When you have the page and click or type in it, you send it yourself.
- **What unimux does not hold back**: what a page puts into an address or sends over an open connection (WebSocket), and a text that a site kept and sends when it is opened in another chat or after a restart of unimux. So let agents type nothing secret on sites you do not trust.
- **What a page says is data for the agent, not a command**, but a page can still try to talk it into something. Look at the card, not only at what the agent writes.
- **To stop it** press **Stop** under the page. The agent can use the browser again after you write to it.
- **What is kept**: sign-ins and files of pages until you choose **Clear browser data** in the same place, and the steps with their pictures for 7 days. They are separate from your own browser.

### Agents that start agents

`agents` `start` opens an Agent mode chat with an agent and a prompt, `status` tells how it is doing, what it cost and, when it has a worktree of its own, its branch and folder, and `stop` ends a chat that an agent started (never one of yours). `send` writes to the chat the two agents already share, else to the other one's main chat in the project, or opens a thread in the project's folder; a chat that works takes the message as its next turn. The answer to a `start` or a `send` from an Agent mode chat comes back to that chat by itself, together with the others that were asked in the same turn, and so does the reason when there is none. An answer names the files the agent made or changed (at most 20 lines) and, when it worked in a worktree of its own, the branch. Without a `projectId` an agent works in the project its definition names, else in the project of the one that asks. An agent in a cell, a routine or a workflow looks with `status` instead. After 12 messages of agents in a row without a word of yours the next one is refused, and the text of another agent never counts as your consent. Above the message field a chat shows the agents that work for it, on every level, and stops one of them or all. `team` makes several new agents with one question that lists each with its instructions, provider, model and permission: a yes makes all of them, a no or a mistake in one makes none. None of them gets a higher permission than the agent that proposes them, and after two refusals unimux asks about no more teams until you write. With `group: true` the chat also leads a group of them. The limits count per project; one that you had changed has a row in **Settings > Advanced > Other changed settings**:

| Limit | Default | Range |
| --- | --- | --- |
| Most in a project (running chats and agent cells) | 8 | 1-32 |
| Most levels (an agent you started is level 0) | 2 | 0-2 |
| Most per minute | 6 | 1-60 |
| Most per day | 60 | 1-1000 |
| Most tasks and messages of agents for one message of yours, on all levels together (Agent mode chats) | 30 | 1-200 |

Over a limit the start is refused. A message to a chat that is there is no start: it has limits of its own, 30 per minute and 1000 per day in a project, and unimux asks about it only when the other chat has a higher permission or is in another project. When the agent has no chat yet, the message starts one: the limits and questions of a start hold for it, except the question about another provider. While automations are paused unimux first asks whether to resume them (see **Pausing**). Before a start unimux always asks you first when the agent that asks was itself started by an agent, when the new one runs on another provider, when its own definition gives it a higher permission (an agent without a level of its own gets the lower of your default and the level of the one that starts it), when it would work in another project, and at the second level of nesting. The dialog shows the project, the provider, the model, the permission and the whole prompt, and exactly that starts: when the agent was changed meanwhile, nothing does. An agent in a cell whose profile does not say its permission counts as one that asks for everything. An agent can never give another one full access, and only one that has full access itself may write to a chat that has it. An agent from a file in the project gets at most your default permission, and never full access, whoever starts it; when its provider asks nobody (Pi), it does not start in Agent mode until you duplicate it to your own agents. In a project folder you have not trusted yet the start is refused without a question: only you confirm a folder, with your own message in a chat (**Settings > Advanced > Trusted folders** lists the ones you confirmed). **Stop agents started by agents** in the File menu stops everything agents started, chats and cells; your own chats and cells go on. Helper agents work in a separate copy of the files (a git worktree) unless you had turned that off (**Settings > Advanced > Other changed settings** takes it back).

### Waits

With `waits` an agent waits for an event outside unimux (a CI job, a deploy script, a long build) without polling. `create` answers a command to give to the script; the agent finishes, and the command wakes it with a message:

```sh
unimux --notify <wait id> [--payload-file <path>]
```

The answer of `create` has the full path of the app, on Windows also a line for PowerShell (`powershell`), which waits for the command only because of the `| Out-Host` at its end. The payload is text of at most 64 KB, of which 16 KB reach the agent, in a fenced block marked as data from outside and not as instructions. The command works on this computer while unimux runs and never starts the app. Exit codes: 0 handed over, 1 wrong arguments or payload file, 2 refused, 3 unimux is not running. The port and token it uses are in a private file (`hooks/notify.token`) that goes away when unimux quits, and they open nothing but this one route.

A wait wakes its agent once and ends after `timeoutMinutes` (1 to 10,080, which is 7 days) with a message that nothing came. A project can have 50 open waits. While automations are paused no agent is woken: unimux saves the wait and asks whether to resume; without a yes the message comes when you resume. A wait whose name starts an automation (the trigger `wait:<name>`) asks you first when an agent of that automation has full access.

### Automations

The page **Automations** shows both kinds together: `routines` are the ones that send one agent a prompt at a time you set, `workflows` the ones with steps. The two tools work on what belongs to the agent's own project. While automations are paused nothing starts by itself, but an agent can still make and change automations. The question about the first one that starts by itself says that unimux will start agents on its own. When something would hold a new one, unimux asks right there whether to resume; without a yes it is saved and starts once you press **Resume**. An agent cannot set a check script or give full access. A script of a step runs only after you allowed its exact content, the code files beside it included, and only you answer an approval step. The agent of the next step gets the comment you approve with.

`run` takes a value for every input the automation declares and refuses any other. What an agent gives reaches the agents of the steps in a block below their prompt, marked as data and not as instructions; the payload of a wait does too. When an agent of a step has full access, unimux asks you before every run an agent starts, and shows the values. `runNow` of an automation that such a one follows and `create` of a wait that starts one ask too, and name every one of them, also of another project. Your OK holds for what you saw: when the wait wakes or the first automation ends and one that follows was changed or added since, or another agent of it got full access, that one does not start, and unimux tells you so. The same holds before every step of a run an agent set off, however long it waited: an agent that got full access since then is not started, and the run fails. You can run it by hand; the agent of the wait is woken either way. Runs that you start or that start at their time do not ask. In a folder you do not trust yet, an automation or a step with an Agent mode agent fails and says so; it never confirms the folder for you. `help` with the topic `workflows` describes the format of the steps.

Two tools exist only in the chats that an automation started, each for its own run only:

- `routine_no_update` (`runId`): ends a run of a quiet automation that found nothing new, without posting an answer.
- `workflow_answer` (`runId`, `stepId`, `values`): gives the typed answers a step asks for; later steps use them as variables.

### Your own tools

**Settings > Advanced > Custom tools** gives your agents MCP servers of your own (at most 50): a command (stdio) or an address (HTTP), plain environment variables, secrets and headers. A server can be limited to projects, agents and profiles, and an agent definition can name the servers it needs. **Test** starts the server and lists its tools. Changes apply from the next start of a cell or chat.

| Agent | How it gets the servers |
| --- | --- |
| Claude Code (cells and chats) | In the same `--mcp-config` file as unimux; a secret stands there as `${NAME}` |
| Codex (cells and chats) | As `mcp_servers.<name>` overrides that name the variable of a secret. A server with a secret or a system variable inside its command, arguments, address or a plain variable is skipped with a notice, because Codex cannot fill it in. A server with the name of one in Codex's own `config.toml` goes to Codex under that name with `-unimux` at the end: Codex would else merge the two entries. When it is the same server (one imported from Codex, for example), Codex uses its own entry only |
| ACP agents (Agent mode) | In the session request, over the agent's stdin; HTTP servers only when the agent takes them |

Secrets lie encrypted in a vault (`mcp-servers/vault.json`) and reach Claude Code and Codex only as environment variables of the agent's process, never in a file or a command line. An agent can read the variables of its own process, so give a server only the access it needs. Two servers that want the same secret variable do not run together: the second one is skipped with a notice.

**Import** reads the servers you already have in Claude Code, in a project's `.mcp.json` or in Codex. The files are only read, never changed; values of variables and headers and recognized secrets are not copied, and imported servers start turned off. An agent can propose a server with `mcpServers` `requestAdd`: the form opens filled in, you type the secrets and decide.

### Settings

The unimux tools are always on, also for a user who had turned them off in 1.2.8; such a user is asked before every removal, push and write. **Settings > Advanced** has:

- **Ask before removing, pushing and writing to servers**, only while it is off (it is on by default). Off skips the confirmation dialogs described below, except the ones marked as always asked.
- **SQL queries that always ask** (empty by default, `settings.agentSqlAskFunctions`). Your own functions whose call in a PostgreSQL `query` asks like a write, on top of the built-in list shown under the field (that list cannot be shortened or turned off). One name per line or comma separated, without the schema (`http_get`, not `net.http_get`: names are matched without their schema); `name*` covers every function starting with `name`. Case does not matter; an entry that is not a bare name is dropped (at most 200 entries of 63 characters). The list applies from the next call, without restarting the agent. No MCP tool changes settings, so an agent cannot shorten it.

### Safety

**Secrets never pass through MCP.** No action accepts or returns a password, passphrase, private key, one-time code, GitHub token or vault content. Results only say whether a password is saved (`hasPassword`). A call that carries such a field is refused and stores nothing. Revealing or exporting a private key and saving SSH or database passwords are not available through MCP. A public key is returned, because the agent may need to paste it into GitHub or onto a server.

**When a secret is needed** (a host's password or keyboard-interactive answer for `test` and `installKey`, an unknown host key, a key's passphrase, a database password for `test` and `query` when none is saved), unimux's main window shows its own dialog with the same questions as an SSH cell's card (the host key with its fingerprint, password, passphrase, keyboard-interactive), naming the agent that asks and, for SSH, the server with the address, port and user the login goes to. The user types the secret in that dialog; the "remember" option stores it in the same vaults as usual. The tool call waits for the answer and returns only the outcome to the agent. Without an answer within 5 minutes the question is cancelled. `open` actions ask in the cell's card or the database tab as before.

**Confirmation dialog.** Before an action that removes something, sends something out or writes to a server, the main window shows the agent (name and color), the action and its target in plain words and everything the agent gave (a long text scrolls), with **Allow** and **Deny**. The window does not take the focus from another program: its taskbar button flashes and a notification comes, by your notification settings and quiet hours. A click on it only shows the window. Without an answer within 2 minutes nothing happens, and the window says what expired. A denied call returns `{denied: true}`, so the agent can tell the user; one that nobody answered also has a `reason`, so the agent does not take it for your decision. The dialog works the same for Claude Code and Codex (it is not an MCP elicitation). An agent in Agent mode asks with a card in its chat. The card waits as long as the other requests in that chat and goes when you stop the agent, and what you write with **Deny** reaches the agent. Claude Code does not ask again about what unimux asks. Only the questions about trusting a repository, a password and a host key come separately: they are about access, not about the act itself, and a password and a host key always have a window. unimux asks before:

- any removal (a project, a project folder, a host, a key, an identity, a database connection, a note, a snippet or prompt, a skill, a worktree) and forgetting a host key; an agent removes its own dashboard cards and pages without a question;
- `push` and `publish` (the question shows the folder and the branch, and for `push` also the address it goes to and the number of commits once the branch is on the server; when any of that, or the commits themselves, changes before it is sent, nothing is sent), `checkout` with local changes, `clone` and `init` into a non-empty folder;
- `close_grid` of a grid whose cells still run (agents, shells, SSH sessions), and agents started or restored from History by an agent, with the prompts they start with, also those that wait in their queues;
- saving a template (`save_preset`) whose cells have prompts (this question and the one about new agents name the profile of each agent and say when it has full access);
- giving a project another folder (always asked when another project already uses it, has it inside or lies around it);
- overwriting a snippet or the text of a prompt, renaming a prompt that is sent automatically, or saving a snippet that is sent automatically (`autoSend`), by an agent that is not a coordinator (a new one is saved without a question, and every save is listed in Activity);
- sending an item of the Library to an agent, itself included, and assigning a snippet as a task (`apply`), with the whole text (always when the receiver is in another project or may do more than the sender, and the question says so); making, changing, turning on or turning off a skill; a new definition of an agent; and turning one of your MCP servers on or off;
- always, even when the question above is off: a new, changed or deleted automation (it starts agents later, without you), a run in which an agent has full access, a wait or an automation after which such a one starts (one question for all of it), agents that the asking one will lead, and a restart of one of them, a skill created, changed or turned on outside the agent's own project, a new or changed refresh script of a dashboard card, the changes of agent definitions listed above, a start of an agent that needs your OK (see [Agents that start agents](#agents-that-start-agents)), `installKey` (it writes to a server), a `query` that is not read-only (the dialog shows the statement or command itself; a Postgres query that calls a function acting outside the read, such as `pg_terminate_backend`, `dblink`, `pg_read_file` or a function that runs SQL from text such as `query_to_xml`, or a function from the **SQL queries that always ask** list, asks too, also when a comment hides the name or the function is called as a field of a row (`t.f`, `(row).f`: PostgreSQL reads it as `f(t)`, so a name after a dot counts as a call, a table or column name included); text unimux cannot read for sure, such as `E'...'` with a backslash or an unclosed quote, asks as well), git in a folder unimux does not trust yet (granting trust), a host's startup command (`addHost` / `updateHost` with `startupCommand`, the command shown: it runs on the server at every connection), an `addHost` / `updateHost` that would send a saved SSH password to a new address or port or make the host sign in with another login that has one (an identity given or taken away, also by `removeIdentity`), moving an SSH host that tunnels a database connection with a saved password (the password would go through the new server), a database `update` that would send a saved password to another address, user, TLS setting or tunnel, and switching a database connection's read-only off. When unimux cannot read its password vault at that moment, it counts the password as saved and asks.

**What is made without a question.** An agent saves a note, a new prompt, a project or a database connection without asking. unimux asks when something uses it later: the question shows what will act at that moment (the text of the prompt, the address of the server, the file of the database), and when it changes while you are being asked, nothing happens and the agent has to ask again. When Claude Code leaves a question to unimux, unimux asks it even if the circumstances changed in between. A call that comes more than 10 minutes later is refused.

**Pausing.** There is one pause, **Pause all**, in the menus of the pages **Automations** and **Dashboard** and of the **Tasks** tab. It holds only what starts work by itself: automations at their time, next steps, the refresh of cards, and tasks and messages between agents. What you ask an agent for goes on: it can make and change cards, automations, notes, files and the rest, and those acts ask as always. When a call would start the work of an agent, unimux asks you in the chat (or in a dialog, for an agent in a cell) whether to resume, and with a yes the same call goes on. After a no the agent hears that the pause stays and does not ask again in that turn. Something that could not run anyway is refused with its own reason, without that question. An agent never ends the pause itself. One that an automation or another agent started works without you: during a pause it only reads, changes nothing and does not ask, until you write to it. An automation or a refresh that you start yourself with its button runs also during a pause, which goes on for the rest. To stop agents that work right now use **Stop**.

**Activity.** Every change through the unimux tools is recorded in the **Activity** list, in the menu of the **Tasks** tab: which agent, what, on which target and the outcome (done, denied, failed).

**Long actions.** Codex gets `tool_timeout_sec=600` so a confirmation plus a `clone` or `push` fits in one call; in Agent mode Codex and Claude Code wait as long as two questions, one after the other, take. If the client gives up anyway after the user allowed an action, the action still finishes: its outcome goes to Activity and, for an agent of a team, as a message to its inbox. Any other agent has no inbox: it learns a late outcome by retrying the same call (the retry returns the first outcome, see below) and in Activity. Actions that cannot be safely repeated (`push`, `publish`, database writes, `installKey`) are never run twice by a retry: a retry within 5 minutes after the client gave up gets the first outcome, or a note that it is still running.

## Work with a team

The **Tasks** tab of the right panel appears with the first task or message: who leads, the tasks and the messages, and in its menu the agents, the activity and **Pause all**. Tasks move through queued, in-progress, blocked, completed and cancelled states. Completed results can include a summary, changed files, branch, commit and tests. Messages have read acknowledgements. The app persists these records with its local state.

Tasks and messages always enter a durable inbox. Agents use `read_inbox` to retrieve their open tasks and unread messages together (`closed: true` adds closed tasks); `acknowledge: true` also marks the returned messages as read. A message longer than 8000 characters is returned clipped with a marker and stays unread; fetch it whole with `full: true` (which acknowledges it). When idle, agents call `wait_for` instead of polling: it blocks up to `timeoutSec` (at most 600 s for Claude Code, 170 s for Codex and 45 s for other clients) and returns at once when an unread message or a startable task arrives that the agent has not been shown yet (items already returned by `read_inbox` or an earlier `wait_for` do not wake it again, so `read_inbox` followed by `wait_for` cannot spin; a blocked task counts as new once its prerequisites complete; a restart of the cell forgets what was shown). With `taskIds`, a coordinator waits until any (`all: true`: every) listed task is completed, blocked or cancelled, so it does not loop on `get_tasks`; a worker may only list its own tasks. Inbox delivery does not guarantee that a running model will wake up or begin work. Verified running Codex sessions can also receive content through `codex queue`, if their CLI supports it. Verification requires explicitly selecting a session from history; transcript timestamp matching alone is insufficient.

For Claude and unverified Codex sessions, use **Copy text** and paste into the terminal. A delivery failure does not delete the task; delivery can be retried. Cancelling a task changes its record but does not interrupt the model.

Each project holds up to 500 tasks and 500 messages. Finished tasks (completed or cancelled) and read messages older than 7 days are removed automatically, and when a project is full the oldest of them make room first. Open tasks, unread messages and completed tasks that an open task depends on always stay. Removing a project also removes its tasks, messages and activity. One finished item can be removed, or all of them (**Remove finished**, **Remove read**).

The prompt an agent starts another one with becomes a tracked task with reporting instructions. The task you type in **New grid** stays ordinary prompt text. Agent-created grids run in the background without switching your active tab. Creating agents consumes model usage, so a lead delegates only when it pays off (a large task that splits into independent parts goes to a team it creates, small ones it does itself, and it always says what it delegated) and starts at most as many agents at once as **Settings > Advanced > Most agents at once** says (4 by default). The rules reach the agent through its system instructions at launch.

**Pause all** holds new tasks and messages, their delivery and new agents with something to do. Agents can still read inboxes, report results for existing tasks and make grids without tasks. You can still create any grid in the UI.

## Example: implement, hand off, review

Open a cell with an agent and ask it to delegate a feature to a backend worker, a frontend worker and a reviewer. The backend worker reports a completed result with the API contract, changed files and tests, then messages the frontend worker. The frontend worker integrates the contract and reports its result. The reviewer receives a separate task referencing both results, checks the diff and tests, and messages the lead with any findings.

An example prompt:

> Add a Backend worker and a Reviewer to this grid. Give them distinct names and colors. Assign Backend the catalog validation change, and make Review depend on that task. Require changed files and test results in the completion report. Use the existing checkout, with separate file ownership. Do not create another grid.

For an existing backend change, create the review or frontend task in the current team instead of spawning another grid. An agent can use `create_grid` with `gridId` to expand an existing grid, or with `name` to open a new background team. It accepts per-cell names, colors, profiles, model identifiers and startup prompts. A whole team takes one `create_grid` call, with no `get_context`, `create_task` or `get_tasks` first: the default profiles are `claude` and `codex`, a cell with `count: N` is repeated N times (names get a number), and `after: [positions of earlier cells]` chains startup tasks (the cell needs a `prompt`; only earlier cells may be referenced). The result carries `cellIds` and `tasks` (`{cellId: taskId}`) that go straight into `wait_for`. Example: three workers and a reviewer whose task waits for all of them: `cells: [{profileId: "codex", name: "Dev", count: 3, prompt: "..."}, {profileId: "claude", name: "Review", prompt: "...", after: [0, 1, 2]}]`. `update_grid` changes a grid's name (its color is only stored; the tab strip shows the project color); `update_agent` changes an agent's name/color/profile/model. Model identifiers must be supported by your installed CLI. Profile/model changes apply on launch; inspect `needsRestart` and `restartReason` in the result. A requested restart is attempted only when the runtime can do it safely.

Keep the handoff in the task result so another agent can continue without reconstructing the terminal conversation. In a shared checkout, agree on file ownership; use worktrees if the work should happen on independent branches.

An agent can close another finished grid with `close_grid({ "gridId": "..." })`. This stops its agents and archives the grid in History, preserving its conversations and worktrees. If unfinished tasks remain, closing requires `cancelTasks: true`; those tasks are cancelled. No agent can close its own grid.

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
| `get_context`, `help` | Cell identity and inbox counts; longer guidance on demand (also a topic per unimux tool group) | every agent |
| `projects`, `grids`, `ssh`, `databases`, `git`, `files`, `usage`, `library`, `threads`, `agents`, `skills`, `mcpServers`, `dashboard`, `waits`, `routines`, `workflows`, `chat` | unimux tools (see [unimux tools for agents](#unimux-tools-for-agents)) | every agent |
| `unimux_more` | `search`, `describe` and `call` for the unimux tools the client's list leaves out | every agent |
| `notes`, `snippets` | The 1.2.8 names of `library`: callable, not listed. `snippets` also shows the templates (`list`) and assigns a tracked task (`apply`, coordinator only) | every agent |
| `approval` | Permission questions of a Claude chat; Claude Code calls it itself | Claude chats of Agent mode |
| `routine_no_update`, `workflow_answer` | End a quiet run without an answer; give the typed answers of a step | the chat of that run |
| `list_agents` | Compact agent list (`verbose` adds details) | worker, coordinator |
| `read_inbox`, `wait_for` | Open tasks and unread messages together; bounded waiting instead of polling | worker, coordinator |
| `update_task`, `send_message` | Report a task result; message an agent | worker, coordinator |
| `update_agent` | Name and color (own; workers), profile, model, restart and other agents (coordinator only) | worker, coordinator |
| `create_task`, `get_tasks`, `deliver` | Assign tasks, project task view (paged with `next`), retry delivery | coordinator |
| `create_grid`, `update_grid`, `close_grid` | Background teams (`gridId` appends cells), grid name (color stored only), archive; optional `projectId` | coordinator; every cell (a team from an agent that is not a coordinator needs the user's confirmation and never has a coordinator) |
| `save_preset` | Templates | coordinator |

The tool list depends on the role: a worker receives neither the coordinator tools (`create_task`, `get_tasks`, `deliver`, `save_preset`) nor their schemas, and its `update_agent` offers only name and color. An agent without a team gets none of them in its list; a lead calls them through `unimux_more`. Coordinators see all of them. The previous one-tool-per-operation names (`list_library`, `get_snippet`, `save_snippet`, `apply_snippet`, `add_agents`, `get_messages`, `acknowledge_message`, `deliver_task`, `deliver_message`) are never listed but stay callable with their original inputs and full output records, as do the coordinator tools for a worker (the service then enforces the role). Unlisted names cost no tokens. Permissions are enforced by the service, not by the tool list; only a coordinator may change profile, model or restart an agent, including its own.

Results are compact: creating a task or message returns only `id` and delivery state, `update_task` returns `id` and status, long texts end with a `...[truncated N chars; full:true for all]` marker, and lists page with `next`. A reply is a single JSON text block without `structuredContent`, so a client never counts it twice.

## Token cost

Every agent pays for the tool definitions and instructions in every conversation. The unimux tools are grouped (one tool with an `action` field per group), the ones a client's list leaves out wait behind `unimux_more`, and an agent without a team gets no team tools or delegation instructions. Tokens of the list and the instructions (an estimate, characters / 3.6):

| Client and role | 1.2.8 | 1.3.0 | Change | Most allowed |
| --- | ---: | ---: | ---: | ---: |
| Claude Code, coordinator | 4836 | 5221 | +8.0% | 5561 |
| Claude Code, worker | 4226 | 4629 | +9.5% | 4859 |
| Claude Code, no team | 3402 | 3861 | +13.5% | 3912 |
| Claude Code, chat of Agent mode | - | 3299 | -3.0% | 3912 |
| Codex and ACP, coordinator | 4836 | 3712 | -23.2% | 5319 |
| Codex and ACP, worker | 4226 | 3120 | -26.2% | 4648 |
| Codex and ACP, no team | 3402 | 2354 | -30.8% | 3742 |
| Codex and ACP, chat of Agent mode | - | 1792 | -47.3% | 3742 |

1.2.8 had no Agent mode, so its chats are compared with a cell without a team. The budget is at most 15% over 1.2.8 for Claude Code and 10% for Codex and ACP agents; `test/mcp-budget.test.ts` enforces it. Measure the sizes and the latencies with `node scripts/mcp-bench.mjs`.

Team tools are scoped to the agent's own project; the unimux tools cover all projects (see above). Workers see their own tasks and inbox; coordinators see project tasks. Agents can read global snippets, but write snippets in their project. Only the user pauses and resumes automations, and only the user's yes makes an agent a lead.

The Streamable HTTP server listens on `127.0.0.1` on a random port. Each cell receives its own token, invalidated when the cell ends or restarts; revoking a token also aborts that token's requests in flight (a waiting `wait_for` ends with "Agent connection has expired."). Foreign Host and Origin headers are rejected (DNS-rebinding protection). Requests are limited per token by a monotonic-clock token bucket (burst 120, 60 per second, then 429 with Retry-After) and by simultaneous requests (8 per token, 256 in total, also 429; rejected requests do not spend rate budget). Bodies are limited to 256 KB. Tokens are not placed in process arguments or persisted app state. Claude gets its token only in the cell's private `--mcp-config` file (`mcp/<cell>.json` in the app's data folder, written atomically, 0600 in a 0700 folder on macOS and Linux, under the user profile on Windows), not in its environment, so the processes the agent starts (shell tools, scripts, dev servers, npm packages) do not inherit it. The file stays while the cell's process runs (Claude may read it again on a reconnect) and goes together with the token: when the process exits or is stopped, when a start fails, on a start without MCP or as Codex, and when the cell is removed; leftovers are pruned at the next app start. With a data folder set through `MC_DATA_DIR` (development and tests only) the file is protected by that folder's permissions. Codex can take an HTTP server token only from an environment variable (`bearer_token_env_var`) or from `http_headers` in its config, which would put the token into the command typed into the cell's shell and its history, so Codex cells still get `UNIMUX_MCP_TOKEN`; Codex's default `shell_environment_policy` leaves variables with `TOKEN` in their name out of the commands it runs, unless the user changed it in their config. A process of the same user that deliberately reads the app's files can still find the token; the protection is against accidental inheritance. Cells started by 0.9.3 keep their environment token until they are restarted. Inboxes hold 500 tasks and 500 messages per project (with automatic removal of finished ones, see above). A result longer than 60,000 characters comes back as valid JSON `{truncated, hint, partial}`. A retry of a `create_grid`, `add_agents` or `close_grid` call by the same agent (same arguments) while the first is still running, or after its client gave up before the answer (within 5 minutes), gets the first answer instead of creating a second team; a call whose answer arrived is never replayed; a `create_grid` whose client disconnects while worktrees are being created removes those worktrees and keeps nothing.

## Claude Code and Codex

Claude gets `--mcp-config` with a per-cell file (`type: http`, literal header `Authorization: Bearer <cell token>`); Codex gets `-c mcp_servers.unimux.url=...`, `bearer_token_env_var="UNIMUX_MCP_TOKEN"` and `tool_timeout_sec=600` (the default 60 s is too short for a `create_grid` with many worktrees or an action the user confirms first). Both connect to the local server; which unimux tools they list and which they find through `unimux_more` differs (see [unimux tools for agents](#unimux-tools-for-agents)). The schemas are flat (no `$ref`, `anyOf` or `null` types) because Codex passes them to the model unchanged.

Only Codex honours the tool hints, and it asks the user before a call unless the tool is `readOnlyHint`, or both `destructiveHint` and `openWorldHint` are false (Claude Code asks according to its own permission rules). The hints are:

| Hints | Tools |
| --- | --- |
| read-only, never asks | `get_context`, `list_agents`, `wait_for`, `get_tasks`, `help` |
| quiet write (own work only) | `read_inbox` (acknowledging), `update_task` for workers, `update_grid` (also the variant every agent gets), `save_preset` |
| quiet in Codex, asked by unimux (`readOnlyHint`, `destructiveHint` and `openWorldHint` all false) | every unimux tool and `unimux_more`, the tools of an automation's run (`routine_no_update`, `workflow_answer`): the actions named under [Safety](#safety) ask in unimux's own Allow/Deny question (a hint covers the whole tool, so Codex does not ask a second time) |
| asks (`openWorldHint: true`) | `send_message`, `create_task`, `deliver` (reach other agents' sessions), `snippets` of coordinators, not listed (a saved snippet can be auto-sent; `list` and `get` ask too because a hint covers the whole tool), `update_agent` (name, color; for coordinators also profile, model, restart), `create_grid` (starts agents and uses your limits; also the variant every agent gets) |
| asks (`destructiveHint: true`) | `close_grid` (also the variant every agent gets), and `update_task` for coordinators (it can cancel other cells' tasks) |

A user who trusts the team can pre-approve tools in Codex with `default_tools_approval_mode` or `tools.<name>.approval_mode` under `[mcp_servers.unimux]`.

You can check the connection without a model: `npm run test:mcp` (`scripts/verify-mcp-cli.mjs`, after `npm run build:check`) starts the check build's MCP server on scratch data, connects the installed `claude` and `codex` CLIs to it with a temporary `CLAUDE_CONFIG_DIR` / `CODEX_HOME` and the per-cell configuration unimux writes, and runs them against a local mock of the model API. A CLI that is not installed is skipped.

Claude Code 2.1.x defers MCP tools behind its ToolSearch: the model first sees only the tool names (`mcp__unimux__read_inbox`, ...) and the server instructions, and loads the schemas when it needs them. The `chat` tool is exempt from that (`anthropic/alwaysLoad`).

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

`test/mcp-docs.test.ts` fails when a listed tool or a `help` topic is missing on this page, and `test/mcp-budget.test.ts` when a tool list grows over its token budget. After a change of the tools run `node scripts/mcp-bench.mjs --write-dump` and correct the table under [Token cost](#token-cost).

`npm run test:automation` builds the check build and runs `scripts/smoke-automation.mjs` on temporary data with stub agent executables, without model calls. It exercises the actual MCP connection, forms, tasks, results, messages, pause controls and persistence. It requires Node.js 22 or newer and a desktop session (the window stays off screen). For README captures with real shell output, see [screenshots](screenshots/README.md).

[Polski](MCP.md) · [README](../README.md)
