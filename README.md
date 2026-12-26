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

<img src="docs/screenshots/main.png" alt="The Agents grid: a Claude Code cell at work with its context meter and turn timer, a Codex cell, a Claude cell asking to approve a Bash command, a shell with test output and an SSH session with its server status bar, with the limit rings at the bottom of the left rail" width="100%" />

</div>

## What it is

unimux is a desktop app for people who run several AI coding agents at once. It has two modes, and a switch in the title
bar changes between them:

- **CLI**: every project gets its own grids of terminals. Each cell runs Claude Code, Codex, another agent, a shell or an SSH session.
- **Agent**: a chat with the same agents. Answers, commands and file changes appear as cards, and you approve what an agent asks for.

The agents keep running in the background, the app tells you which one is working, which one waits for you and why, and
every conversation comes back after a restart. Around the agents it has the tools you reach for while they work: files and
an editor, Git, SSH and SFTP, databases, a library of notes and prompts, and the limits and usage of your accounts.

unimux starts the agent CLIs installed on your computer, with the sign-in they already have. It does not come with a model
or a subscription of its own.

It is a native app built with Tauri 2 and Rust (a small installer, no bundled browser), with real terminals:
ConPTY on Windows and login shells on macOS. The interface is in English, Polish, German, Spanish, French and Portuguese.

## Features

- **Agents in a grid**: agent, shell and SSH cells as cards, from 1 cell up to 5×4, with live statuses, the reason a cell waits, context usage and a turn timer
- **Nothing gets lost**: conversations resume after a restart, closed grids go to History, tabs can move to their own windows
- **Agent mode**: a chat with your agents, one board for everything that waits for you, your own agents, skills, workflows and a schedule
- **Many agent CLIs**: install, update and sign in to them from Settings, and choose the default one
- **Limits, usage and cost**: a ring for each limit, a switcher that changes the Claude account at a limit, and what your tokens are worth next to what you pay
- **Dashboard**: cards and pages that agents build when you ask for them
- **AI team (optional MCP)**: a coordinator that splits work between worker agents, with tasks, messages and a panel that shows a stuck team
- **Prompts at scale**: a prompt queue per cell, one prompt to many agents, saved prompts with variables, search across every past conversation
- **Files beside the agents**: a file tree, editor tabs, Markdown preview, CSV and Parquet tables; drop a file beside the grid to read it next to the agents
- **Git panel**: changes, commit, history graph, publish to GitHub and clone
- **SSH and SFTP**: saved hosts and keys, SSH cells with a server status bar, a two-pane file manager and remote file editing
- **Databases**: Postgres, MySQL / MariaDB, SQLite and Redis, also through an SSH tunnel

### Agents in a grid

- **Grids** from 1 cell up to 5×4, row layouts like `3+2`, merged cells and several grids per project. Projects can be grouped in folders; the tab strip shows the grids and files of every project (or only the active one) and `Ctrl+Tab` goes back to the tab you used last.
- **Cells as cards**: each cell has a header with the agent's icon, its status, name, details such as profile, model, worktree branch or user@host, and its own color. `Ctrl+1` to `Ctrl+9` focus a cell; the command palette finds any agent of any project by name or conversation title.
- **Per-cell setup**: name, color, startup prompt, agent or shell profile, model, MCP role, start folder and an optional isolated `git worktree`. Closing a worktree cell checks for uncommitted files and unmerged commits first. Grids can be saved as templates and opened in any project.
- **Statuses with a reason**: working ("working: Edit 3:12", with the time of the turn), waiting for you, "needs approval: Bash" the moment a permission question opens, and a red mark with the exit code when a command or CLI fails. A desktop notification and a sound say which agent finished or needs you; `Ctrl+Alt+PageDown` jumps to the next one that waits, and an optional **Waiting for you** panel lists them across all grids and windows.
- **Context usage** in the header of Claude and Codex cells ("32%") with a small bar, amber over 70% and red over 90%. It is read from the conversation files when the agent reports, never by polling.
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
    <td width="50%"><img src="docs/screenshots/palette.png" alt="Command palette searching for new: actions for projects, folders, grids, templates, SSH, notes, prompts and databases, and new terminals" /></td>
    <td width="50%"><img src="docs/screenshots/detached.png" alt="The Development grid of four shells in its own window with Add and Attach back" /></td>
  </tr>
  <tr>
    <td align="center"><sub><code>Ctrl+K</code>: actions, tabs, agents, notes, prompts and past conversations</sub></td>
    <td align="center"><sub>A grid in its own window</sub></td>
  </tr>
</table>

### Agent mode

Press `Ctrl+Shift+A` or use the switch in the title bar. Agents in the other mode keep working while you are away.

- **Chat**: answers, commands and file changes appear as cards with their diffs. When an agent asks for permission, you allow or deny it in the chat. Write to the agent while it works: the message goes into the conversation at once, or with `Ctrl+Enter` (`Cmd+Enter` on macOS) when the agent is done. A thread can be branched from an earlier answer.
- **From the grid to the chat and back**: a Claude Code or Codex conversation moves between the modes with **Open as chat** and **Open in terminal**.
- **Trusted folders**: the first message in a new folder asks whether you trust it, because the files of a project can make an agent start programs. Folders you already trust in Claude Code or Codex count too.
- **Threads**: one board with chat threads and terminal agents together: who needs you, who works, who waits, what is unread and what is done.
- **Your own agents**: a name, instructions, a model, a permission level, skills and MCP servers. Agents are saved in Claude Code's own file format, in unimux only, in a project or for all your projects, and also start in a terminal cell.
- **Skills and MCP servers**: see, create, edit and turn off skills. Add your own MCP servers once, test them, or import the ones you already have, and choose which projects and agents get them. Secrets are stored encrypted.
- **Agents that start agents**: an agent can hand work to others within limits you set per project. unimux asks you when a new agent would run on another provider, work in another project or get more permissions, and **Stop all agents** stops everything that agents started.
- **Conductor**: put several agents in one channel and write to all of them. The lead decides who takes the request, and `@name` sends a message straight to one agent.
- **Workflows**: a sequence of prompts, conditions, your approvals, notifications and scripts. A run continues where it stopped after a restart.
- **Schedule**: send an agent a prompt every hour, day, week or month, at your own interval, or once. It is off until you turn it on, works only while unimux runs, and uses your subscription without you watching.

A script of a dashboard card, a routine or a workflow runs only after you saw its exact content and allowed it, and any change of it asks again.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-chat.png" alt="A chat with Claude Code: the diff of a changed file, a passing test run and a request to allow a command, with Allow once and Deny" /></td>
    <td width="50%"><img src="docs/screenshots/threads.png" alt="The Threads board with chats and terminal agents in the columns Needs you, Working, Waiting and Unread, and finished threads below" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Chat: a file change and a command that waits for your permission</sub></td>
    <td align="center"><sub>Threads: chats and terminal agents on one board</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/agent-editor.png" alt="Editor of an agent called reviewer: description, provider and model, permissions, a skill, an MCP server and its instructions" /></td>
    <td width="50%"><img src="docs/screenshots/workflows.png" alt="Editor of the workflow Prepare a release: a review step, a condition with an approval, release notes and a notification, with the prompt of the first step" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Your own agent</sub></td>
    <td align="center"><sub>A workflow with a condition and an approval</sub></td>
  </tr>
</table>

### Providers

- **Built in**: Claude Code, Codex, OpenCode, Gemini, GitHub Copilot, Grok, Cline, Kimi, Mistral Vibe, Devin, Pi, Qwen Code, Goose and more. You can add your own commands and compatible endpoints.
- **Settings > Providers** shows which ones are installed and signed in. Install, update and sign in or out there, and choose the default provider and model for new cells and agents.
- The context meter, conversation search and exact statuses in terminal cells work with Claude Code and Codex. For the other agents the working and waiting status in a terminal cell is approximate.

### Limits, usage and cost

- **Limit rings**: the left rail shows what is left of each limit as a ring, with a mark for an even pace. Point at a ring for every account, its plan, the time of each reset, Claude's weekly limits per model and extra usage. It also says when a sign-in expired, or a subscription ended or is unpaid.
- **Several accounts**: on Windows you can save several Claude accounts and choose the one Claude Code uses; several Codex accounts work on Windows and macOS.
- **Switcher**: at a threshold of the 5-hour or weekly limit (95% and 98% by default) it moves Claude Code to the saved account with the most room, or the one whose weekly limit resets soonest, right away or after you confirm. It comes back to your primary account after its reset, and sessions stopped by the account change are continued for you.
- **Limit warnings**: a notification at a share of a limit you choose, and optionally when a limit is available again.
- **Usage**: tokens, their value at API prices and the cache hit rate over 7, 30 or 90 days, by model, project, agent and more, next to what you actually pay for your plans. Claude Code and Codex conversations already on your disk are counted too. The values are estimates, not a bill.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/limits.png" alt="The view of a limit ring: three Claude accounts with their plans, 5-hour and 7-day limits and reset times, and automatic account switching turned on" /></td>
    <td width="50%"><img src="docs/screenshots/usage.png" alt="The Usage page over 30 days: value at API prices, tokens, cache hit rate and the amount paid, a daily chart of Claude Code and Codex, and a table by model" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Limit rings with every account</sub></td>
    <td align="center"><sub>Usage: tokens, their value and what you pay</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/providers.png" alt="Settings, Providers section: the default provider and thirteen connected agents with their versions, one with an update available" /></td>
    <td width="50%"><img src="docs/screenshots/dashboard.png" alt="The Dashboard of a shop: orders today, tests, store figures, a chart of the week, returns to check, a list for today and sales by category" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Providers in Settings</sub></td>
    <td align="center"><sub>A dashboard built by an agent</sub></td>
  </tr>
</table>

### Dashboard

- **Cards**: ask an agent for a number, a chart, a table or a text, and it appears on the Dashboard. You move, resize or remove cards, or ask the agent for a change. A card can refresh itself with a script, without using a model.
- **Pages**: agents can also add whole pages in Markdown or HTML. HTML pages have no access to unimux or the network, and their scripts stay off until you click **Run page**. This isolation was checked in the app on Windows, but not yet by hand on a Mac.

### AI team and unimux tools for agents

- **AI team**: give Claude Code or Codex cells a **Coordinator** or **Worker** role and they get local MCP tools for tasks, messages and background grids. A coordinator can split a large task between workers it starts itself and wait for their results; the AI team panel shows tasks, messages and agents that never started or stopped, with one click to restart them. See [Agents and local MCP](docs/MCP.en.md).
- **Agents can run unimux**: every Claude Code and Codex cell, with or without a role, and every agent in Agent mode can manage unimux through its MCP tools the way you do with the mouse: open projects and grids, add an SSH host and connect to it, query databases, commit and push with git, use the library, read your usage, and build dashboard cards and workflows. Removing, pushing and writing to servers wait for your **Allow** in unimux, passwords are typed only in unimux's own dialog and never reach the agent, and every action is listed in Activity. A switch in **Settings > Agents** turns it off. See [unimux tools for agents](docs/MCP.en.md#unimux-tools-for-agents).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/grid-dialog.png" alt="New grid dialog with a review-team template: a 2x2 layout, Claude Code and Codex profiles, coordinator and worker roles and startup prompts" /></td>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="Settings, SSH section: vault, session restore, seven terminal themes and the status bar items" /></td>
  </tr>
  <tr>
    <td align="center"><sub>A review team: roles, profiles and startup prompts</sub></td>
    <td align="center"><sub>Settings, with a search that finds a single option</sub></td>
  </tr>
</table>

### SSH and SFTP

- **SSH view** in the left rail: saved hosts as colored cards in groups with tags, keys (generate Ed25519, ECDSA, RSA or post-quantum ones, or import), identities and known hosts. Keys and passwords are encrypted with Windows DPAPI or the macOS Keychain and never reach agents.
- **Post-quantum key exchange** for cells, SFTP and database tunnels when the server knows it (OpenSSH 9.0 and newer), against traffic recorded today and decrypted later. Point at the server's name in the status bar to see which one a connection uses.
- **SSH cells in any grid**, or a whole group opened as a grid. A cell connects behind a **connect card** with the steps, the host key and password questions and a log, with **Reconnect** when it fails.
- **Status bar** under every connected SSH terminal: the server's system and name, CPU with a small graph, memory, network, uptime, logged-in users and the root disk (amber over 80%, red over 90%), with details on hover.
- **In the terminal**: command suggestions from the host's history and your saved prompts, **Tab** completion of paths that exist on the server, seven color themes (per host if you like) and **Bulk send** of one command to every checked session.
- **SFTP**: your computer on the left, the server on the right. Drag files and folders between them, move, rename, delete, set permissions and run SFTP through sudo, with a transfer queue that asks Replace, Skip or Keep both.
- **Remote files in tabs**: open a server file in an editor tab and `Ctrl+S` writes it back with its permissions; when it changed on the server meanwhile, you choose to reload it, see the differences or overwrite it.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/ssh-session.png" alt="Two SSH cells: one connected with ls output, the status bar and its disk card, one showing the connect card that asks to trust a new host key" /></td>
    <td width="50%"><img src="docs/screenshots/sftp.png" alt="SFTP view: local files on the left with a marquee selection, the server on the right with a typed path and folder suggestions, finished uploads below" /></td>
  </tr>
  <tr>
    <td align="center"><sub>SSH cells: status bar and the connect card</sub></td>
    <td align="center"><sub>SFTP: two panes, typed paths, marquee selection, transfers</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/ssh.png" alt="SSH view: colored host cards grouped by production, staging and no group, with the details of web-1" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>SSH view: hosts, keys, identities and known hosts</sub></td>
  </tr>
</table>

### Git

- **Changes and commit**: staged, unstaged and untracked groups, diffs in tabs, a commit box with **Commit & Push**, and fetch, pull and push with counters.
- **History** as a graph with branches and merges, searchable and fast with long histories.
- **Publish to GitHub** for a repository without a remote (it creates the repository, adds `origin` and pushes), and **Clone** into the project folder or a new folder that becomes a project.
- **Safe with downloaded repositories**: a repository whose own configuration could start programs opens read-only until you trust it. See [Git panel and repository trust](docs/GIT.md).

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/git.png" alt="Git panel with staged, not staged and untracked files, the history graph and a working-tree diff" /></td>
    <td width="50%"><img src="docs/screenshots/git-clone.png" alt="Clone repository dialog with a repository URL and a folder name" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Git panel: changes, diff and history graph</sub></td>
    <td align="center"><sub>Clone a repository</sub></td>
  </tr>
</table>

### Databases

- **Postgres, MySQL / MariaDB, SQLite and Redis** in a database panel with folders and colors. Connections can go through one of your SSH hosts (no open ports needed), use TLS and be marked read-only. Passwords are encrypted like SSH secrets, and the drivers are built in.
- **Tree and tables**: databases, schemas, tables, views, routines, columns, keys, indexes and DDL. Table data with paging, sorting, a WHERE filter and edits that wait highlighted until you save them in one transaction ("Show SQL" first if you like).
- **SQL editor**: run the statement at the cursor (`Ctrl+Enter`), the selection or the whole script, several result sets, cancel, explicit transactions, export, and a per-connection **query history** with search and favorites.
- **Redis**: a key tree grouped by `:`, every value type with editing and TTL, a console, Pub/Sub and server info.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/database.png" alt="Postgres products table with two staged edits highlighted and the connection tree with Local, Files and Production folders" /></td>
    <td width="50%"><img src="docs/screenshots/sql.png" alt="SQL editor with a join query, its result set and the query history with a favorite" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Table data with staged edits</sub></td>
    <td align="center"><sub>SQL editor and query history</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/redis.png" alt="Redis key browser with a tree of catalog keys and a hash open" /></td>
    <td width="50%"><img src="docs/screenshots/db-connection.png" alt="Connection form of a read-only Postgres connection: SSH and TLS page with a tunnel through db-1 and Require TLS" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Redis key browser</sub></td>
    <td align="center"><sub>Connections through an SSH host, with TLS</sub></td>
  </tr>
</table>

### Files and library

- **Files and editor**: a fast file tree with git markers, preview tabs, a code editor with syntax highlighting, a Markdown preview, CSV tables (up to 200,000 rows) and Parquet files. Files changed by an agent reload by themselves. `Ctrl+N` opens an untitled file, and "Open in unimux" from Explorer (or "Open With" in Finder) opens any text file in the editor.
- **Find everywhere**: `Ctrl+F` in the editor (`Ctrl+H` adds replace), the Markdown preview, diffs, CSV and Parquet tables and large files, and `Ctrl+Shift+F` in a terminal.
- **Library** (`Ctrl+Shift+B`): notes and prompts in one list with shared search, tags and pins, for every project or one. A note can become a prompt and back, and either can be sent to a cell or a chat.
- **Notes** (`Ctrl+Shift+O`): Markdown with highlighted code, checklists you tick in the preview, templates, a note as a full tab and quick capture of a terminal selection (`Ctrl+Shift+L`).
- **Prompts**: reusable texts for one cell or the whole grid, with variables like `{{focus}}` or `{{focus:default}}` that are asked before pasting, plus `{{project}}`, `{{path}}`, `{{branch}}`, `{{date}}` and `{{clipboard}}`.
- **Monitor**: the CPU and memory of every cell's processes and of the app itself, and ending a process inside a cell.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/library.png" alt="The Library panel beside the grid: pinned and other notes and prompts with their tags, search and filters" /></td>
    <td width="50%"><img src="docs/screenshots/find.png" alt="Code editor with the find box: match case, whole word and regular expression toggles and 12 matches" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Library: notes and prompts beside the grid</sub></td>
    <td align="center"><sub>Editor with the find box</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/monitor.png" alt="Monitor panel listing the processes of every cell with CPU and memory" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Monitor: processes of every cell</sub></td>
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
- **git** 2.26 or newer, only for the Git panel and worktree cells.

### Updates

Updates are never installed without your click. The title bar offers a new version, and **Settings > General > Updates** chooses between **Manual** (the default) and **Automatic**, which asks at start. When agents are still working, the update can wait until they finish. See [Updating](docs/UPDATES.md).

## Quick start

1. Add a project (any folder), or drag a folder from Explorer or Finder onto the Projects panel. Agents run in that folder.
2. Press `Ctrl+Shift+G` (`Cmd+Shift+G` on macOS) to create a grid and pick a profile for each cell, or start from a template.
3. Work. Status marks show which agent is waiting for you and why; `Ctrl+K` finds anything.
4. Press `Ctrl+Shift+A` to try Agent mode: choose an agent, write a message and confirm that you trust the folder.

## Keyboard shortcuts

On macOS, use `Cmd` instead of `Ctrl` and `Option` instead of `Alt`. Every shortcut can be changed in **Settings > Keyboard shortcuts**.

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
- [Agents and local MCP](docs/MCP.en.md)
- [Git panel and repository trust](docs/GIT.md)
- [SSH connections and SFTP](docs/SSH.md)
- [Updating](docs/UPDATES.md)
- [Which download to choose](docs/releases/DOWNLOADS.md)
- [Development and architecture](docs/DEVELOPMENT.md)

Release notes of every version are in [docs/releases](docs/releases) and on the [Releases](https://github.com/daven-team/unimux/releases) page; the app shows them under **What's new** in **Settings > General**.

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
