# README screenshots

The PNGs in this folder come from the real application (the Tauri check build) in English. `scripts/capture-readme.mjs` builds all of its demo data in a temporary folder and never loads an installed app's data:

- an **Atlas storefront** project (plus two more project entries) that is a scratch git repository with a few commits, a merged branch and staged, modified and untracked files, three grids (**Agents**, **Development**, **Logs**), notes, prompts with variables and a review-team preset;
- scripted stand-ins for the `claude` and `codex` commands in the scratch home: they print a fixed demo session, post the status hooks a real Claude Code would (so the cells show "working: Edit" and "needs approval: Bash") and never contact a model; demo transcripts with token counts only give the context meter its numbers;
- demo AI accounts for the limit rings: fake Claude logins (one signed in, two saved) and a fake Codex login, whose limits come from a local stand-in for the usage endpoints (`MC_USAGE_CLAUDE_URL`, `MC_USAGE_CLAUDE_TOKEN_URL`, `MC_USAGE_CODEX_URL`), so nothing reaches Anthropic or OpenAI;
- SSH hosts on the local test server `scripts/ssh-test-server.mjs` (status bar answers of a Debian server, SFTP and a small shell over a demo folder) and a second test server whose host key is not trusted yet, for the connect card; a few more hosts that are never contacted;
- a SQLite file, a local Postgres (`scripts/pg-test-server.mjs`, PGlite) and a local Redis (`scripts/redis-test-server.mjs`) with demo data, plus two listed connections that are never opened;
- for the Agent mode, Usage, Dashboard and Providers images, a copy of all of this in a second start of the app (`scripts/screens/readme-demo.mjs`): saved chats, two agents of its own, an automation that waits for an approval, dashboard cards, transcripts with a month of made-up token counts, and a list of folders the demo user already trusts. The fake provider CLIs of the test suite (`src-tauri/crates/unimux-fakeagents`, chosen with `MC_FAKE_PROVIDERS`) answer in the chat, small scripts that only print a version stand in for the other installed CLIs, and `MC_PROVIDER_VERSIONS_FILE` replaces the lookup of new versions.

From the repository root, with Node.js 22 or newer and dependencies installed:

```sh
npm run build:check
node scripts/capture-readme.mjs
```

`npm run build:check` builds the check flavour of the app (`src-tauri/target/check/release`: release profile with the `dev-overrides` and `test-bridge` features), which is the only one that honours the variables below; a release build ignores them and would run on your real profile. `MC_APP_BINARY` points the script at another check build. A desktop session is required. The script uses `MC_DATA_DIR` for isolated state, `MC_OFFSCREEN=1` to keep its window away from the desktop, and a dynamically allocated `MC_DEBUG_PORT` to control and capture the WebView over the DevTools protocol (CDP). It does not modify source files or an installed app's settings. The shell cells use cmd on Windows and bash on macOS.

| Image | View |
| --- | --- |
| `main.png` | The Agents grid: Claude Code and Codex cells, one of them asking for a permission, a shell with test output and an SSH session with its status bar |
| `main-light.png` | The same grid in the light theme, for readers who use GitHub in light |
| `agent-chat.png` | Agent mode: a chat with its open steps (a file change, a test run) and a command that waits for permission |
| `threads.png` | Agent mode: the list of agents, on top an automation, a terminal cell and a chat that need you |
| `agent-editor.png` | Agent settings on the right with an agent of its own: face, model, permissions, skills and instructions |
| `workflows.png` | The editor of an automation with a prompt, a condition and an approval |
| `limits.png` | The limit rings of the left rail and the open card: the Claude account in use and two more to switch to |
| `usage.png` | The Usage page: what is left on every account, and 30 days of tokens, their value at API prices and what the plans cost |
| `providers.png` | Settings, Providers and accounts: the default provider and the installed agents, one with an update |
| `dashboard.png` | The Dashboard with cards an agent made: numbers, charts, a table and a text |
| `grid-dialog.png` | New grid with the Review team template: the number of cells and who works in them |
| `detached.png` | The Development grid in its own window |
| `split.png` | A Markdown preview beside the Development grid |
| `file-drop.png` | A file dragged from the Files panel over the grid, with the zone that opens it beside the grid |
| `palette.png` | Command palette searching for "new" |
| `ssh-session.png` | Two SSH cells: a connected one with the status bar and its processor card, and the connect card asking to trust a new host key |
| `ssh.png` | SSH: the details of web-1 in the panel on the right, beside the Agents grid |
| `sftp.png` | SFTP: a marquee selection on the local side, a typed remote path with folder suggestions |
| `settings.png` | Settings, the section Terminal and SSH |
| `git.png` | Git on the right with the changed files and the history, a working-tree diff in the middle |
| `git-clone.png` | Clone repository dialog |
| `database.png` | A Postgres table with two staged edits and the connection tree |
| `sql.png` | SQL editor with a result set and the query history |
| `redis.png` | Redis key browser with a hash |
| `db-connection.png` | The settings of a connection in the panel on the right: through an SSH host, with TLS |
| `library.png` | The Library on the right: notes and prompts in one list |
| `find.png` | Editor with the find box |
| `monitor.png` | Monitor panel with the CPU and memory of the agents, the shells and the app |

To review a capture before replacing the tracked images, pass an output directory:

```sh
node scripts/capture-readme.mjs ./capture-review
```

`--only main,sftp` captures only the named images (each step starts from the Agents grid, so cells that the `main` step fills, such as the test output and the SSH session, stay empty without it; the images of the second start always work on their own), and `--hold` stops after the setup, prints the debug port and keeps the app running to try steps by hand. `--verify` runs the workspace checks of `scripts/verify-workspace-ui.mjs` after the capture.

The script logs its temporary demo directory and closes its own app instance and test servers when finished. Temporary data is kept for inspection. CDP sets the page viewport to 1600×1000 (the detached window 1400×860); platform fonts and test timings may vary. Inspect every image before committing it.

The app also gets a scratch home (`USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`), so it never reads your profile, `~/.claude`, `~/.codex`, `~/.ssh` or the data of an installed app. The app shows the project folder path (shell prompts, the SFTP local pane). If your system temp path includes your personal name, set `MC_CAPTURE_ROOT` to a generic, writable directory before capturing, and `TEMP` and `TMP` to the same one: the app under test gets a home only below the temp folder. For example, in PowerShell:

```powershell
$env:MC_CAPTURE_ROOT = $env:TEMP = $env:TMP = 'D:\Temp\demo'
node scripts/capture-readme.mjs
```
