# README screenshots

The PNGs in this folder come from the real application (the Tauri check build) in English. `scripts/capture-readme.mjs` builds all of its demo data in a temporary folder and never loads an installed app's data:

- an **Atlas storefront** project (plus two more project entries) that is a scratch git repository with a few commits, a merged branch and staged, modified and untracked files, three grids (**Agents**, **Development**, **Servers**), notes, prompts with variables and a review-team preset;
- scripted stand-ins for the `claude` and `codex` commands in the scratch home: they print a fixed demo session, post the status hooks a real Claude Code would (so the cells show "working: Edit" and "needs approval: Bash") and never contact a model; demo transcripts with token counts only give the context meter its numbers;
- demo AI accounts for the limit rings: fake Claude logins (one signed in, two saved) and a fake Codex login, whose limits come from a local stand-in for the usage endpoints (`MC_USAGE_CLAUDE_URL`, `MC_USAGE_CLAUDE_TOKEN_URL`, `MC_USAGE_CODEX_URL`), so nothing reaches Anthropic or OpenAI;
- SSH hosts on the local test server `scripts/ssh-test-server.mjs` (status bar answers of a Debian server, SFTP and a small shell over a demo folder) and a second test server whose host key is not trusted yet, for the connect card; a few more hosts that are never contacted;
- a SQLite file, a local Postgres (`scripts/pg-test-server.mjs`, PGlite) and a local Redis (`scripts/redis-test-server.mjs`) with demo data, plus two listed connections that are never opened;
- for the Agent mode, Usage, Dashboard and Providers images, a copy of all of this in a second start of the app (`scripts/screens/readme-demo.mjs`): saved threads, two agents of its own, a workflow that waits for an approval, dashboard cards, transcripts with a month of made-up token counts, and a list of folders the demo user already trusts. The fake provider CLIs of the test suite (`src-tauri/crates/unimux-fakeagents`, chosen with `MC_FAKE_PROVIDERS`) answer in the chat, small scripts that only print a version stand in for the other installed CLIs, and `MC_PROVIDER_VERSIONS_FILE` replaces the lookup of new versions.

From the repository root, with Node.js 22 or newer and dependencies installed:

```sh
npm run build:check
node scripts/capture-readme.mjs
```

`npm run build:check` builds the check flavour of the app (`src-tauri/target/check/release`: release profile with the `dev-overrides` and `test-bridge` features), which is the only one that honours the variables below; a release build ignores them and would run on your real profile. `MC_APP_BINARY` points the script at another check build. A desktop session is required. The script uses `MC_DATA_DIR` for isolated state, `MC_OFFSCREEN=1` to keep its window away from the desktop, and a dynamically allocated `MC_DEBUG_PORT` to control and capture the WebView over the DevTools protocol (CDP). It does not modify source files or an installed app's settings. The shell cells use cmd on Windows and bash on macOS.

| Image | View |
| --- | --- |
| `main.png` | The Agents grid: Claude Code and Codex cards with statuses, context usage and the turn timer, a shell with test output and an SSH session with its status bar |
| `agent-chat.png` | Agent mode: a chat with a file change, a test run and a command that waits for permission |
| `threads.png` | The Threads board: chats and terminal agents by who needs you, who works and what is done |
| `agent-editor.png` | The editor of an own agent: instructions, model, permission, skills and MCP servers |
| `workflows.png` | A workflow with a prompt, a condition and an approval |
| `limits.png` | The limit rings of the left rail and the open card with three Claude accounts |
| `usage.png` | The Usage page over 30 days: tokens, their value at API prices, the cache hit rate and what the plans cost |
| `providers.png` | Settings, Providers: the default provider and the installed agent CLIs, one with an update |
| `dashboard.png` | The Dashboard with cards an agent made: numbers, charts, a table and a text |
| `grid-dialog.png` | New grid with the review-team preset: profiles, roles and startup prompts |
| `detached.png` | The Development grid in its own window |
| `split.png` | A Markdown preview beside the Development grid |
| `file-drop.png` | A file dragged from the Files panel over the grid, with the zone that opens it beside the grid |
| `palette.png` | Command palette searching for "new" |
| `ssh-session.png` | Two SSH cells: a connected one with the status bar and its disk card, and the connect card asking to trust a new host key |
| `ssh.png` | SSH tool: the hosts by group on the left, the grid and the details of web-1 |
| `sftp.png` | SFTP: a marquee selection on the local side, a typed remote path with folder suggestions, finished uploads |
| `settings.png` | Settings, SSH section: themes and status bar items |
| `git.png` | Git panel: staged, modified and untracked files, the history graph and a working-tree diff |
| `git-clone.png` | Clone repository dialog |
| `database.png` | A Postgres table with two staged edits and the connection tree |
| `sql.png` | SQL editor with a result set and the query history |
| `redis.png` | Redis key browser with a hash |
| `db-connection.png` | Connection form: a tunnel through an SSH host and TLS |
| `library.png` | The Library in the right column: notes and prompts in one list |
| `find.png` | Editor with the find box |
| `monitor.png` | Monitor panel with the processes of every cell |

To review a capture before replacing the tracked images, pass an output directory:

```sh
node scripts/capture-readme.mjs ./capture-review
```

`--only main,sftp` captures only the named images (each step starts from the Agents grid, so cells that the `main` step fills, such as the test output and the SSH session, stay empty without it; the images of the second start always work on their own), and `--hold` stops after the setup, prints the debug port and keeps the app running to try steps by hand. `--verify` runs the workspace checks of `scripts/verify-workspace-ui.mjs` after the capture.

The script logs its temporary demo directory and closes its own app instance and test servers when finished. Temporary data is kept for inspection. CDP sets the page viewport to 1600×1000 (the detached window 1400×860); platform fonts and test timings may vary. The status bar shows the version in `tauri.conf.json` at capture time (a release bumps it afterwards). Inspect every image before committing it.

The app also gets a scratch home (`USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`), so it never reads your profile, `~/.claude`, `~/.codex`, `~/.ssh` or the data of an installed app. The app shows the project folder path (shell prompts, the SFTP local pane). If your system temp path includes your personal name, set `MC_CAPTURE_ROOT` to a generic, writable directory before capturing. For example, in PowerShell:

```powershell
$env:MC_CAPTURE_ROOT = 'D:\Temp\demo'
node scripts/capture-readme.mjs
```
