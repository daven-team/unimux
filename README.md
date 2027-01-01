<div align="center">

<img src="resources/branding/banner.png" width="100%" alt="unimux - terminal workspace for coding agents" />

<br />

**Run Claude Code, Codex and other coding agents side by side, in a terminal grid or as a chat, on Windows and macOS.**

[![Release](https://img.shields.io/github/v/release/daven-team/unimux?style=flat-square&color=f4f4f5&labelColor=18181b)](https://github.com/daven-team/unimux/releases/latest)
[![Downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdaven-team%2Funimux%2Fbadges%2Fdownloads.json&style=flat-square)](https://github.com/daven-team/unimux/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/daven-team/unimux/ci.yml?branch=main&style=flat-square&label=tests&labelColor=18181b)](https://github.com/daven-team/unimux/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-f4f4f5?style=flat-square&labelColor=18181b)](#install)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-f4f4f5?style=flat-square&labelColor=18181b)](LICENSE)

[**Download**](https://github.com/daven-team/unimux/releases/latest) · [Features](#features) · [Install](#install) · [Shortcuts](#keyboard-shortcuts) · [Docs](#documentation) · [Po polsku](README.pl.md)

<br />

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/main-light.png" />
  <img src="docs/screenshots/main.png" alt="The Agents grid: a Claude Code cell at work, a Codex cell, a Claude cell that asks to run a command, a shell with test output and an SSH session with its server status bar, with the limit rings at the bottom of the left rail" width="100%" />
</picture>

</div>

## What it is

unimux is a desktop app for people who run several AI coding agents at once. It has two modes, and a switch in the title
bar changes between them:

- **CLI**: every project gets its own grids of terminals. Each cell runs Claude Code, Codex, another agent, a shell or an SSH session.
- **Agent**: a chat with the same agents. Each has a face, and who needs you is on top of the list.

The agents keep running in the background, and every conversation comes back after a restart. Around them are the tools you
reach for while they work: files and an editor, Git, SSH and SFTP, databases, a library of notes and prompts, and the limits
and usage of your accounts. Both modes have the same frame: your projects or agents are on the left, your work is in the
middle, and the tools are icons at the right edge that open beside it.

unimux starts the agent CLIs installed on your computer, with the sign-in they already have. It does not come with a model
or a subscription of its own.

It is a native app built with Tauri 2 and Rust (a small installer, no bundled browser), with real terminals:
ConPTY on Windows and login shells on macOS. The interface is in English, Polish, German, Spanish, French and Portuguese.

## Features

- **Agents in a grid**: agent, shell and SSH cells, from 1 cell up to 5×4, with the reason a cell waits for you
- **Agent mode**: a chat with your agents, ready ones and your own, with groups, pictures and files
- **Nothing gets lost**: conversations resume after a restart, closed grids go to History, tabs can move to their own windows
- **Voice** (Windows): dictate a message, or talk with an agent and hear the answers
- **Programs of your computer** (Windows, off by default): an agent in a chat can click and type in another program, and asks you before every step
- **Browser beside the chat** (Windows, off for agents by default): an agent can open and use web pages where you see every step, and asks you before a form is sent
- **On your desktop** (Windows): an island on every display that says who needs you, a dock with the faces of your agents, and a small chat
- **Automations, dashboard and skills**: work that runs by itself, cards that agents make for you, and instructions that teach them a task
- **Many agent CLIs**: install, update and sign in to them from Settings, and choose the default one
- **Limits, usage and cost**: how much of each limit is left, a switcher that changes the Claude account at a limit, and what your tokens are worth next to what you pay
- **Agents that work together**: one agent splits a task between others and leads them
- **Prompts at scale**: a prompt queue per cell, one prompt to many agents, saved prompts with variables, search across every past conversation
- **Files, Git, SSH, SFTP and databases** beside the agents

### Agents in a grid

- **Grids** from 1 cell up to 5×4, row layouts like `3+2`, merged cells and several grids per project. Projects can be grouped in folders; the tab strip shows the grids and files of every project (or only the active one) and `Ctrl+Tab` goes back to the tab you used last.
- **Quiet cells**: the head of a cell has the mark of the agent, its name and one word when it matters. `Ctrl+1` to `Ctrl+9` focus a cell; the command palette finds any agent of any project by name or conversation title.
- **A new grid** asks how many cells and who works in them. Names, tasks, your own layout and a separate copy of the project for each agent (a `git worktree`) are folded below. Closing a cell with a separate copy checks for uncommitted files and unmerged commits first. Grids can be saved as templates and opened in any project.
- **Statuses with a reason**: working, "Has a question", "Needs approval: a command" the moment the question opens, and a red mark when a command or CLI fails. A desktop notification and a sound say which agent is done or needs you. Who needs you is on top of the Projects panel, across all grids and windows; `Ctrl+Alt+PageDown` jumps to the next one.
- **Prompts**: queue prompts for a busy agent (`Ctrl+Shift+D`), send one prompt to several agents in every grid and window (`Ctrl+Shift+U`), and interrupt, restart or mute every agent of a grid at once.
- **Conversations**: search every Claude Code and Codex conversation of all projects (`Ctrl+Alt+F`), bring back closed grids and past conversations from History, and export a conversation to Markdown.
- **Tabs in their own window**: drag a grid, a file or a database tab out of the window for a second monitor. Terminals keep running, and the tab comes back when you close that window.
- **A file beside the grid**: drag a file from the Files panel, Explorer or Finder over the grid and drop it on the zone at its edge to read it next to the agents, with a divider you can drag. Dropped on the tab strip it opens as a tab; dropped on a cell, its path goes into the agent's input.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/split.png" alt="A Markdown preview of README.md beside a grid of four shells with test output" /></td>
    <td width="50%"><img src="docs/screenshots/file-drop.png" alt="README.md dragged from the Files panel over the grid: a zone at the grid's right edge says Drop here to open beside the grid" /></td>
  </tr>
  <tr>
    <td align="center"><sub>A file beside the grid</sub></td>
    <td align="center"><sub>Drop a file on the zone at the grid's edge</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/palette.png" alt="Command palette searching for new: prompts, agents, chats, projects, terminals, grids, templates, SSH, notes and databases" /></td>
    <td width="50%"><img src="docs/screenshots/detached.png" alt="The Development grid of four shells in its own window with Add and Attach back" /></td>
  </tr>
  <tr>
    <td align="center"><sub><code>Ctrl+K</code>: actions, tabs, agents, notes, prompts and past conversations</sub></td>
    <td align="center"><sub>A grid in its own window</sub></td>
  </tr>
</table>

### Agent mode

Press `Ctrl+Shift+A` or use the switch in the title bar. Agents in the other mode keep working while you are away.

- **The list** on the left: your agents with their faces and the last thing they said, over all projects. Who needs you is on top, from chats, terminals and automations.
- **The tools** on the right: files, Git, databases, SSH, the Monitor and the Library are icons at the right edge. One click opens a tool beside the chat, another puts it away.
- **Chat**: one line says what the agent does now, and its steps are one row you can open. A chat can branch from an earlier answer.
- **Permissions**: a new chat starts on **Auto**. The agent works in the project without asking, and asks before anything that can do harm or leaves the project. You allow or deny it above the message field. A script you allow can call other files of the project, and the agent may change those too.
- **Write while it works**: Claude Code, Codex and Pi get the message at once, or with `Ctrl+Enter` (`Cmd+Enter` on macOS) when they are done. Other agents get it when they are done.
- **Pictures and files**: paste a screenshot or drop a file, and ask the agent to show you a picture or hand you a file. On Windows the plus menu also takes a picture of a window or a part of the screen, and you can draw on it before you send it.
- **Context and side questions**: a ring in the message field shows how full the conversation is, and a click offers to compact it. With `/btw` you ask about a chat beside it, and nothing of that goes into the chat (Claude Code, Codex and Pi).
- **Model and effort**: one picker in the head of the chat. unimux remembers your choice for each agent.
- **From the grid to the chat and back**: a Claude Code or Codex conversation moves between the modes with **Open as chat** and **Open in terminal**.
- **Your own agents**: pick a face and say what the agent should help with. **Agent settings** on the right change its model, permissions, instructions, skills, notifications and, on Windows, its voice. Agents are saved in Claude Code's own file format, in unimux only, in a project or for all your projects.
- **Agents and skills** is a page with your own on top and ready ones below: 19 agents and 24 skills, sorted by what they are for. Add one as it is or change it first. A skill is a file that teaches an agent a task; you can write your own and turn any of them off.
- **Groups**: drag one agent onto another and talk to both in one chat. One of them leads, and `@name` sends a message straight to one agent.
- **Trusted folders**: before the first message in a new folder unimux asks whether you trust it, because the files of a project can make an agent start programs. Folders you already trust in Claude Code or Codex count too.
- **Automations**: say what to do and when, or build it from prompts, conditions, your approvals, notifications and scripts. None starts without your consent. Automations work only while unimux runs, and use your subscription.
- **Agents that start agents**: an agent can hand work to others, within limits. unimux asks you when a new agent would run on another provider, work in another project or get more permissions.

A script of a dashboard card or an automation runs only after you saw its exact content and allowed it, and any change of it asks again.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-chat.png" alt="A chat with Claude Code: the steps with the diff of a changed file and a passing test run, and a request to run a command, with buttons to deny or allow it" /></td>
    <td width="50%"><img src="docs/screenshots/threads.png" alt="Agent mode: on top of the list of agents an automation, a terminal cell and a chat that need you, and a finished chat in the middle" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Chat: a file change and a command that waits for your permission</sub></td>
    <td align="center"><sub>Who needs you, from chats, terminals and automations</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-editor.png" alt="The settings of an agent called reviewer: its face, model, permissions, skills and instructions" /></td>
    <td width="50%"><img src="docs/screenshots/workflows.png" alt="Editor of the automation Prepare a release: a review, a condition with an approval, release notes and a notification" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Your own agent</sub></td>
    <td align="center"><sub>An automation with a condition and an approval</sub></td>
  </tr>
</table>

### Voice

On Windows you can speak instead of typing, in English, Polish, German, Spanish, French and Portuguese.

- **Dictation**: the microphone in the message field writes down what you say. You read it before you send it.
- **Conversation**: talk with an agent and hear its answers. Hold a button or a key while you speak, or let the microphone listen all the time.
- **The language you speak** has its own setting and does not follow the language of the app. At first it is the one of Windows; change it where you speak or in **Settings > Voice**.
- **On your computer**: speech is recognised and read aloud there, without an account, and recordings are not sent anywhere. The first use downloads the models.

### On your desktop

- **Island** (Windows): a small pill at the top of each display, up to three, says who works, who asks, who failed and who is done, and takes short answers. It makes room while unimux or a full-screen program is in front on that display.
- **Dock** (Windows): the faces of your agents at the edge of the screen. A click opens a small chat.
- **In the background**: on Windows and macOS unimux can stay open when you close its window, start with the system and keep the computer awake while agents work.

The island and the dock never take the keyboard from the program you work in, and you can turn off both.

### Providers

- **Built in**: Claude Code, Codex, OpenCode, Gemini, GitHub Copilot, Grok, Cline, Kimi, Mistral Vibe, Devin, Pi, Qwen Code, Goose and more. You can add your own commands and compatible endpoints.
- **Settings > Providers and accounts** shows which ones are installed and signed in. Install, update and sign in or out there, and choose the default provider and model for new cells and agents.
- The context meter, conversation search and exact statuses in terminal cells work with Claude Code and Codex. For the other agents the working and waiting status in a terminal cell is approximate.

### Limits, usage and cost

- **Limit rings**: the left rail has two rings for each provider that tells its limits: the outer one is what is left of the 7 days, the inner one of the 5 hours. Point at them, or click to keep the card open, for every account, every limit and the time of each reset. A thin line on every bar shows an even pace. It also says when a sign-in expired, or a subscription ended or is unpaid.
- **Several accounts**: on Windows you can save several Claude accounts and choose the one Claude Code uses; several Codex accounts work on Windows and macOS.
- **Switcher**: turn it on, and when little is left of the 5-hour or weekly limit (5% and 2% by default) it moves Claude Code to the saved account with the most room, or the one whose weekly limit resets soonest, right away or after you confirm. It comes back to your primary account after its reset, and sessions stopped by the account change are continued for you. It can switch Codex accounts too.
- **Limit warnings**: a notification when less than a share you choose is left, and optionally when a limit is available again.
- **Usage**: tokens, their value at API prices and the cache hit rate over 7, 30 or 90 days, by model, project, agent and more, next to what you actually pay for your plans. Claude Code and Codex conversations already on your disk are counted too. The values are estimates, not a bill.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/limits.png" alt="The card of a limit ring: the Claude account in use with its plan, what is left of its limits and when they reset, and two more accounts to switch to" /></td>
    <td width="50%"><img src="docs/screenshots/usage.png" alt="The Usage page: what is left on four accounts, and 30 days of usage with the value at API prices, the tokens, the amount paid and a daily chart of Claude Code and Codex" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Limit rings with every account</sub></td>
    <td align="center"><sub>Usage: limits, tokens, their value and what you pay</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/providers.png" alt="Settings, Providers and accounts: the default provider and the installed agents, one with an update" /></td>
    <td width="50%"><img src="docs/screenshots/dashboard.png" alt="The Dashboard of a shop: orders today, tests, store figures, a chart of the week, returns to check, a list for today and sales by category" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Providers in Settings</sub></td>
    <td align="center"><sub>A dashboard built by an agent</sub></td>
  </tr>
</table>

### Dashboard

- **Cards**: say what you want to keep an eye on. An agent makes a number, a chart, a table or a text of it. You move, resize or remove cards, or ask the agent for a change. A card can refresh itself with a script, without using a model.
- **Pages**: agents can also add whole pages in Markdown or HTML. HTML pages have no access to unimux or the network, and their scripts stay off until you click **Run page**. This isolation was checked in the app on Windows, but not yet by hand on a Mac.

### Agents that work together

- **One agent leads**: ask an agent in a cell to split a task between several agents. unimux asks you once, then that agent leads the others, and the **Tasks** tab on the right shows who does what and who got stuck.
- **Agents can run unimux**: every Claude Code and Codex cell and every agent in Agent mode can do in unimux what you do with the mouse: open projects and grids, add an SSH host and connect to it, query databases, commit and push with git, use the library, read your usage, and make dashboard cards and automations. Removing, pushing and writing to servers wait for your **Allow**, passwords are typed only in unimux's own dialog and never reach the agent, and every action is listed in Activity. See [Agents and the unimux tools](docs/MCP.en.md).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/grid-dialog.png" alt="New grid dialog with the Review team template: six cell counts and who works in each of the four cells" /></td>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="Settings, the section Terminal and SSH: the shell, the theme of SSH terminals and restored connections" /></td>
  </tr>
  <tr>
    <td align="center"><sub>A new grid from a template</sub></td>
    <td align="center"><sub>Settings, with a search that finds a single option</sub></td>
  </tr>
</table>

### SSH and SFTP

- **SSH** at the right edge: saved hosts by group, keys (generate Ed25519, ECDSA, RSA or post-quantum ones, or import), identities and known hosts. Keys and passwords are encrypted with Windows DPAPI or the macOS Keychain and never reach agents.
- **Post-quantum key exchange** for cells, SFTP and database tunnels when the server knows it (OpenSSH 9.0 and newer), against traffic recorded today and decrypted later. Point at the server's name in the status bar to see which one a connection uses.
- **SSH cells in any grid**, or a whole group opened as a grid. A cell connects behind a **connect card** with the steps, the host key and password questions and a log, with **Reconnect** when it fails.
- **Status bar** under every connected SSH terminal: the server, its processor and memory, and the disk when it runs out of room, with details on hover.
- **In the terminal**: command suggestions from the host's history and your saved prompts, **Tab** completion of paths that exist on the server, seven color themes (per host if you like) and **Bulk send** of one command to every checked session.
- **SFTP** in a tab beside your grids: your computer on the left, the server on the right. Drag files and folders between them, move, rename, delete, set permissions and run SFTP through sudo, with a transfer queue that asks Replace, Skip or Keep both.
- **Remote files in tabs**: open a server file in an editor tab and `Ctrl+S` writes it back with its permissions; when it changed on the server meanwhile, you choose to reload it, see the differences or overwrite it.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/ssh-session.png" alt="Two SSH cells: one connected with ls output, the status bar and its processor card, one showing the connect card that asks to trust a new host key" /></td>
    <td width="50%"><img src="docs/screenshots/sftp.png" alt="SFTP: local files on the left with a marquee selection, the server on the right with a typed path and folder suggestions" /></td>
  </tr>
  <tr>
    <td align="center"><sub>SSH cells: status bar and the connect card</sub></td>
    <td align="center"><sub>SFTP: two panes, typed paths, marquee selection</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/ssh.png" alt="The details of the SSH host web-1 in the panel on the right, beside a grid of agents, a shell and an SSH session" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>The details of a host beside the grid</sub></td>
  </tr>
</table>

### Git

- **Changes and commit**: staged, unstaged and untracked groups, diffs in tabs, one button that commits everything and one that brings the branch level with the server. Every push asks first.
- **History** as a graph with branches and merges, searchable and fast with long histories.
- **Publish to GitHub** for a repository without a remote (it creates the repository, adds `origin` and pushes), and **Clone** into the project folder or a new folder that becomes a project.
- **Safe with downloaded repositories**: a repository whose own configuration could start programs opens read-only until you trust it. See [Git panel and repository trust](docs/GIT.md).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/git.png" alt="Git on the right with the changed files and the history, and the diff of a file in the middle" /></td>
    <td width="50%"><img src="docs/screenshots/git-clone.png" alt="Clone repository dialog with a repository URL and a folder name" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Git panel: changes, diff and history graph</sub></td>
    <td align="center"><sub>Clone a repository</sub></td>
  </tr>
</table>

### Databases

- **Postgres, MySQL / MariaDB, SQLite and Redis**, with folders and colors. Connections can go through one of your SSH hosts (no open ports needed), use TLS and be marked read-only. Passwords are encrypted like SSH secrets, and the drivers are built in.
- **Tree and tables**: databases, schemas, tables, views, routines, columns, keys, indexes and DDL. Table data with paging, sorting, a WHERE filter and edits that wait highlighted until you save them in one transaction ("Show SQL" first if you like).
- **SQL editor**: run the statement at the cursor (`Ctrl+Enter`), the selection or the whole script, several result sets, cancel, explicit transactions, export, and a per-connection **query history** with search and favorites.
- **Redis**: a key tree grouped by `:`, every value type with editing and TTL, a console, Pub/Sub and server info.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/database.png" alt="Postgres products table with two staged edits highlighted and the connection tree with the folders Files, Local and Production" /></td>
    <td width="50%"><img src="docs/screenshots/sql.png" alt="SQL editor with a join query, its result set and the query history with a favorite" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Table data with staged edits</sub></td>
    <td align="center"><sub>SQL editor and query history</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/redis.png" alt="Redis key browser with a tree of catalog keys and a hash open" /></td>
    <td width="50%"><img src="docs/screenshots/db-connection.png" alt="The settings of a read-only Postgres connection in the panel on the right: through the SSH host db-1, with Require TLS" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Redis key browser</sub></td>
    <td align="center"><sub>Connections through an SSH host, with TLS</sub></td>
  </tr>
</table>

### Files and library

- **Files and editor**: a fast file tree with git markers, preview tabs, a code editor with syntax highlighting, a Markdown preview, CSV tables (up to 200,000 rows) and Parquet files. Files changed by an agent reload by themselves. `Ctrl+N` opens an untitled file, and "Open in unimux" from Explorer (or "Open With" in Finder) opens any text file in the editor.
- **Find everywhere**: `Ctrl+F` in the editor (`Ctrl+H` adds replace), the Markdown preview, diffs, CSV and Parquet tables and large files, and `Ctrl+Shift+F` in a terminal.
- **Library** (`Ctrl+Shift+B`): notes and prompts in one list on the right, with shared search, tags and pins, for every project or one. A note can become a prompt and back, and either can be sent to a cell or a chat.
- **Notes** (`Ctrl+Shift+O`): Markdown with highlighted code, checklists you tick in the preview, templates, a note as a full tab and quick capture of a terminal selection (`Ctrl+Shift+L`).
- **Prompts**: reusable texts for one cell or the whole grid, with variables like `{{focus}}` or `{{focus:default}}` that are asked before pasting, plus `{{project}}`, `{{path}}`, `{{branch}}`, `{{date}}` and `{{clipboard}}`.
- **Monitor**: the CPU and memory of every cell and chat and of the app itself, and ending a process inside a cell.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/library.png" alt="The Library on the right of the grid: pinned and other notes and prompts with their tags, search and filters" /></td>
    <td width="50%"><img src="docs/screenshots/find.png" alt="Code editor with the find box: match case, whole word and regular expression toggles and 12 matches" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Library: notes and prompts beside the grid</sub></td>
    <td align="center"><sub>Editor with the find box</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/monitor.png" alt="Monitor panel on the right of the grid: the agents and shells of two grids and the app itself, with their CPU and memory" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Monitor: what each cell uses</sub></td>
  </tr>
</table>

## Install

Download the latest version from [Releases](https://github.com/daven-team/unimux/releases/latest):

| Platform | File |
|---|---|
| Windows 10 / 11 (x64) | `unimux-Setup-x.y.z.exe` |
| macOS 12 or newer, Apple Silicon | `unimux-x.y.z-mac-arm64.dmg` |
| macOS 12 or newer, Intel | `unimux-x.y.z-mac-x64.dmg` |

The Windows installer sets unimux up for the current user and installs the WebView2 runtime if it is missing. On macOS, open the DMG and drag unimux into Applications; ZIP archives of the app are attached as well. Which file to choose is explained in [Downloads](docs/releases/DOWNLOADS.md).

The builds are not signed with a paid certificate. On Windows, SmartScreen may ask for *More info > Run anyway*; on macOS, use **System Settings > Privacy & Security > Open Anyway**.

### Requirements

- **The agents you want to run** on your shell's `PATH`: for example [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`) or the [Codex CLI](https://github.com/openai/codex) (`codex`), signed in to your own account. When one is missing, unimux offers to install it.
- **Windows**: [PowerShell 7](https://aka.ms/powershell) is the default shell of new cells (Windows PowerShell and cmd work too).
- **git** 2.26 or newer, only for Git and for agents that work in a separate copy.

### Updates

Updates are never installed without your click. A chip in the title bar offers a new version, and a click on the version at the bottom of the window looks for one at once. When agents are still working, the update can wait until they finish. See [Updating](docs/UPDATES.md).

## Quick start

1. Choose the folder your agents will work in. More projects come the same way, or by dragging a folder onto the Projects panel.
2. unimux asks once how you want to start: **Talk to an agent** or **Work in a terminal**. `Ctrl+Shift+A` (`Cmd+Shift+A` on macOS) switches between the two at any time.
3. Write what you need. Who needs you is on top of the left panel, with the reason; `Ctrl+K` finds anything.
4. Press `Ctrl+Shift+G` (`Cmd+Shift+G` on macOS) for a grid of several agents.

## Keyboard shortcuts

On macOS, use `Cmd` instead of `Ctrl` and `Option` instead of `Alt`; only `Ctrl+Tab` stays the same. Every shortcut can be changed in **Settings > Shortcuts**.

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Command palette |
| `Ctrl+Shift+A` | Switch between Agent and CLI mode |
| `Ctrl+Shift+G` | New grid or grid template |
| `Ctrl+Shift+T` | New tab with a single terminal |
| `Ctrl+Shift+N` | Add an agent to the current grid |
| `Ctrl+Shift+H` | History of conversations and grids |
| `Ctrl+1` ... `Ctrl+9` | Focus a cell of the current grid |
| `Ctrl+Alt+Arrows` | Move between cells |
| `Ctrl+Shift+M` | Maximize or restore the cell |
| `Ctrl+Tab` | Recently used tab (hold `Ctrl` to go further back) |
| `Ctrl+Alt+PageDown` / `PageUp` | Next / previous cell that waits for you |
| `Ctrl+Shift+D` | Prompt queue of the focused cell |
| `Ctrl+Shift+U` | One prompt to several agents |
| `Ctrl+Alt+F` | Search all Claude and Codex conversations |
| `Ctrl+Shift+B` | Library |
| `Ctrl+Shift+O` | Library, notes only |
| `Ctrl+Shift+F` | Find in a terminal |

The full list is in [Keyboard shortcuts](docs/SHORTCUTS.md).

## Documentation

- [Keyboard shortcuts](docs/SHORTCUTS.md)
- [Status, alerts and AI accounts](docs/ALERTS.md)
- [Agents and the unimux tools](docs/MCP.en.md)
- [Git panel and repository trust](docs/GIT.md)
- [SSH connections and SFTP](docs/SSH.md)
- [Updating](docs/UPDATES.md)
- [Which download to choose](docs/releases/DOWNLOADS.md)
- [Development and architecture](docs/DEVELOPMENT.md)

Release notes of every version are in [docs/releases](docs/releases) and on the [Releases](https://github.com/daven-team/unimux/releases) page; the app shows them under **What's new** at the bottom right.

## Building from source

unimux is built with Tauri 2 and Rust (backend), React, TypeScript and xterm.js (interface) and Vite. With Node.js, the Rust toolchain and, on Windows, the Visual Studio C++ build tools:

```powershell
git clone https://github.com/daven-team/unimux
cd unimux
npm install
npm run dev
```

Tests, the release build and the real-app checks are described in [Development](docs/DEVELOPMENT.md). The screenshots above come from the real app with demo data: see [how they are captured](docs/screenshots/README.md).

Ideas and bug reports are welcome in [Issues](https://github.com/daven-team/unimux/issues).

## License

[PolyForm Noncommercial 1.0.0](LICENSE), see [NOTICE](NOTICE): free for any noncommercial use. Versions up to and including 1.2.8 were released under the MIT License and remain available under it. Not affiliated with Anthropic or OpenAI. Claude Code, Codex and the other agents are their respective owners' products.
