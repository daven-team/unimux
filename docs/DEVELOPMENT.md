# Development

You need Node.js (CI uses Node 26), the Rust toolchain (CI pins it in `.github/workflows/ci.yml`) and, on Windows, the Visual Studio C++ build tools (`scripts/msvc-run.mjs` loads their environment for the Tauri and cargo commands). On macOS the Xcode command line tools are enough.

```powershell
git clone https://github.com/daven-team/unimux
cd unimux
npm install           # .npmrc sets legacy-peer-deps
npm run dev           # the Tauri app with the Vite dev server (hot reload of the UI)
npm test              # vitest (test/**/*.test.ts)
npm run cargo -- test --workspace --manifest-path src-tauri/Cargo.toml   # the Rust tests
npm run typecheck     # tsc for the renderer, src/shared, the build configs and the tests
npm run gen:check     # the generated window.mc contract, message table and golden corpus are up to date
npm run build:check   # optimized exe with the test bridge and dev overrides (src-tauri/target/check) for real-app scripts
npm run build         # release build and installer: NSIS on Windows, app + DMG on macOS (src-tauri/target/release/bundle)
npm run check:bundle  # the bundle carries no node.exe, no .node addon and no JS outside the renderer bundle
node scripts/smoke-start.mjs # Windows: start the check build like a shortcut does (no console) in a scratch profile
npm run test:start    # CI only: install the release setup silently and start the installed exe the same way
```

Built with Tauri 2, Rust, TypeScript, React, Zustand, xterm.js, CodeMirror, Vite and Vitest. The shipped app has no Node: the UI is a Vite bundle embedded in the Rust binary, and Node is only a build and test tool.

| Path | What lives there |
|---|---|
| `src/shared` | Pure logic shared by the UI and the scripts: layouts, state model, launch commands, status tracking, the message tables (`messages.ts`, `updateMessages.ts`) |
| `src/renderer` | The UI; `src/renderer/src/bridge` is `window.mc` over Tauri (`mcApi.ts` and `api.d.ts` are the contract) |
| `src-tauri` | The Rust workspace: the app (`crates/unimux-app`) and its crates, one per subsystem ([architecture](tauri/ARCHITECTURE.md)) |
| `test` | Vitest suites, the golden corpus the Rust tests check against, and `PORTING.md` |
| `scripts` | Build helpers, generators, the release scripts and the real-app checks (`verify-*.mjs`, `smoke-*.mjs`, `perf-*.mjs`) |
| `resources` | Icons, the brand artwork and the macOS entitlements; `src-tauri/resources` has the installer hooks and the bundled ConPTY |

Every user-facing string goes through `tr()`: the Polish text is the key and `src/shared/messages.ts` (or `updateMessages.ts`) has the English, German, Spanish, French and Portuguese entries. `test/i18n.test.ts` checks that none is missing, and `npm run gen:messages` regenerates the table the Rust side reads.

## How it works

```mermaid
flowchart LR
  W["WebView<br/>React + xterm.js (WebGL)"] <-- "IPC commands and events,<br/>terminal data as binary frames" --> A["unimux (Rust, one process)<br/>state, terminals, SSH, SFTP, databases,<br/>git, accounts, hook and MCP servers, updates"]
  A --> T["Pseudo terminals<br/>Windows: ConPTY<br/>macOS: openpty<br/>-> shells, claude, codex"]
```

- **One Rust process.** The window is a WebView2 (Windows) or WKWebView (macOS) page; everything else runs in the `unimux` process on a tokio runtime with one actor per subsystem: state, terminals, the hook and MCP servers, git, files and search, SSH, SFTP, databases, accounts and limits, notifications and updates. A session that panics (an SSH connection, a database) ends alone and is restarted; terminals share one supervised actor. Reloading the window keeps every agent alive and replays its output.
- **Terminals.** On Windows each cell gets a ConPTY from the bundled, newer `conpty.dll` and `OpenConsole.exe` and a Job Object, and unimux implements Windows Terminal's `win32-input-mode`, which delivers real key release events (that is what makes hold Space to talk work in Claude Code). An agent cell starts `claude` or `codex` directly, and your shell appears in the cell when the agent ends. macOS uses POSIX pseudo terminals with interactive login shells. Terminal output reaches the page as binary frames with flow control, so a dozen chatty agents never freeze the UI.
- **Status.** Claude Code reports through per-cell hooks passed with `--settings` (your own `settings.json` is never touched). Codex calls a per-process `notify` hook when a turn completes, which also reports the conversation id; its approval prompts arrive as terminal notifications (OSC 9), a usage-limit error is recognized from its output, and an activity heuristic is the fallback. See [Status and alerts](ALERTS.md#how-codex-reports-a-turn).
- **Resume.** Claude cells start with a known `--session-id` and resume with `--resume`. Codex sessions are matched to their cell from `~/.codex/sessions` and resumed with `codex resume`.
- **Background sessions.** Sessions of the active project's other tabs start in the background a moment after launch (one or two at a time, paused while you type or resize). The setting `backgroundLoad` chooses visible only, the active project (default) or every project; it has a row in **Settings > Advanced > Other changed settings** while it is not the default. At most 12 sessions (`BACKGROUND_MAX_CELLS` in `src/shared/backgroundLoad.ts`) start this way per launch; the rest start when their tab is opened.
- **Secrets.** SSH keys and passwords, database passwords and saved logins are encrypted with Windows DPAPI or the macOS Keychain (the `unimux Safe Storage` item) in the same format the Electron versions used (`unimux-oscrypt`), so 1.1.x can still read them after a downgrade. See [SSH connections](SSH.md#where-secrets-live).
- **Local app state.** Projects, layouts, snippets and MCP inboxes live in `%APPDATA%\unimux\state.json` on Windows and `~/Library/Application Support/unimux/state.json` on macOS, the same folder every version since 0.9.0 uses (older ones used `ajzakomator`; see [Branding](BRANDING.md)). Update checks contact GitHub Releases. Agents run their own CLIs and use the services configured for those CLIs.

`docs/tauri/` holds the design and the log of the 1.2.0 rewrite from Electron to Tauri: [ARCHITECTURE.md](tauri/ARCHITECTURE.md) (process model, crates, IPC, updates), [PLAN.md](tauri/PLAN.md) and [PROGRESS.md](tauri/PROGRESS.md).

## Packaging

`npm run build` runs `tauri build`, which builds the renderer (`npm run build:ui` into `out/tauri-renderer`) and embeds it in the binary. Windows gets an NSIS installer for the current user (`tauri.conf.json`) that carries the WebView2 bootstrapper, the bundled ConPTY (`tauri.windows.conf.json`) and the installer hooks in `src-tauri/resources/installer-hooks.nsh` (the hand-over from an Electron 1.1.x install, the taskbar identity of existing shortcuts and the "Open in unimux" entries). macOS gets an app and a DMG with an ad-hoc signature for macOS 12 or newer (`tauri.macos.conf.json`). `npm run check:bundle` checks that no Node runtime slipped into the bundle and that the voice program `unimux-voice` is in it. That program links a library of its own, which `npm run build` and `npm run build:check:voice` fetch and check once (1.2 GB unpacked on Windows, outside of the repository; `UNIMUX_SHERPA_DIR` names another folder); see [Voice](tauri/ARCHITECTURE.md#voice-130).

The release assets of each platform (the names the download page and older clients know, the `.app.tar.gz` the macOS updater installs and the minisign signatures) are made by `scripts/release-build-assets.mjs` in CI; `scripts/prepare-release-assets.mjs` verifies them and writes the update manifests (`latest.json` for 1.2 and newer, `latest.yml` and `latest-mac.yml` for 1.1.x installs). See [Updating](UPDATES.md).

## CI

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) is many small jobs side by side:

- **Plan** decides what the run does (`scripts/ci-plan.mjs`, `scripts/ci-run.mjs`).
- **Checks**, on every push to `main` or a `release-*` branch and every pull request: types, formatting, generated files and the page's build (Linux), the vitest suites in two halves (Windows), `cargo clippy` in the release, dev and check flavours, and the Rust tests in three parts (`scripts/ci-rust-tests.mjs`), both on Windows and macOS. The job named **Checks** passes only when all of them did.
- **Packages**, on `v*` tags, manual runs, once a night when `main` has something new, and in pull requests that touch the packaging: Windows x64, macOS Apple Silicon and macOS Intel, with the checks of the bundle (no Node, the voice program, no dev overrides in the release binary), the signed release assets, the installed app started without a console, and the update from 1.2.8.

The Rust tests run in the cargo profile `checks` (`src-tauri/Cargo.toml`): the release with all its rules, without the optimiser for most crates. To run a part like CI does: `node scripts/msvc-run.mjs node scripts/ci-rust-tests.mjs system` (needs `cargo-nextest` and a built or empty `out/tauri-renderer/index.html`).

A manual run (**Actions > CI > Run workflow**, any branch) is a full rehearsal of a release. When it is green and the very same commit is tagged afterwards, the run of the tag finds it, ends in a minute, and its artifacts are the ones that are published; nothing is built twice. Any other commit is checked and built again.

[`.github/workflows/tauri.yml`](../.github/workflows/tauri.yml) does once a week, and by hand, what is too slow for every push: the Rust tests with the debug rules and the code of the check build, unsigned bundles with the update from 1.1.4 on Windows, the SSH and database server matrices in Docker, and the check build started on macOS.

A job that GitHub finds no machine for ("The job was not acquired by Runner", mostly macOS) ends the run red although nothing of it ran. `node scripts/ci-watch.mjs <run id>` waits for a run and starts such jobs again, up to five times; `npm run publish-release` waits the same way. By hand: `gh run rerun <run id> --failed`.

Releases are published by the **Publish release** workflow ([`.github/workflows/release.yml`](../.github/workflows/release.yml)) from the artifacts of a green CI run of exactly the tagged commit (`scripts/verify-release-build.mjs`); `npm run publish-release` drives the whole sequence. Never publish from a local build.

## Real-app checks

The `verify-*.mjs`, `smoke-*.mjs` and `perf-*.mjs` scripts start the check build (`npm run build:check`, or the binary in `MC_APP_BINARY`) on a scratch data folder and a scratch home, with `MC_DATA_DIR`, `MC_OFFSCREEN=1` and `MC_DEBUG_PORT`, and drive it over the DevTools protocol (`scripts/tauri-app.mjs`, `scripts/real-app.mjs`). They never touch the real `%APPDATA%\unimux`, `~/.claude` or `~/.codex`. `node scripts/real-app-run.mjs` runs all of them and sorts the results. `npm run test:automation` (MCP automation) and `npm run test:mcp` (the MCP server with the installed Claude Code and Codex CLIs and a mock model) are shortcuts for two of them.

Before a release, on a machine with Claude Code and Codex installed: `node scripts/verify-cli-contract.mjs` (the CLI flags unimux relies on still exist with the same arity) and `node scripts/verify-team-start.mjs` (a coordinator starts its workers in the real app).

## Performance

Windows, after `npm run build:check`:

- `node scripts/perf-hidden.mjs` (output and timers of a minimized window) and `node scripts/bench-jank.mjs` (UI smoothness) are the regression checks.
- `node scripts/perf-grid.mjs` (frame times and long tasks of a busy 5x4 grid) and `npm run perf` (`scripts/perf-profile.mjs`, startup and idle profile) give more detail.
- `node scripts/perf-latency.mjs` (Windows and macOS) times the keystroke-to-echo latency of a local shell and an SSH cell.

Keep the status indicators free of infinite CSS animations: one running animation makes the WebView present a frame at every vsync (about 40 % of a core on a 240 Hz display; the 1.0.8 dot pulse cost 43 % with 16 cells). The one exception is the working mark (`src/renderer/src/components/StatusMark.tsx`, `statusStyles.css`), a layer of its own that turns in 60 steps a second at most; it stands still while the window is hidden and under reduced motion. The shapes and colours of all state marks are in `src/shared/stateMarks.ts`. The face of an agent is a picture (`resources/faces`, made by `npm run gen:faces` in a headless Edge or Chrome; run it after a change in `src/shared/faceLooks.ts` or `FACE_COLORS`, `npm run gen:check` tells when it was forgotten). Only four places have one that is alive (`src/renderer/src/agent/LiveFace.tsx`, `faceLife.ts`): one in the window at a time, loaded when it is first needed and only where `AgentAvatar` is told `isLive`, about 35 frames in a second while it moves, and still after one round until something happens; one that works moves for 3 seconds in 12. It stands still while the window is hidden and never starts under reduced motion. The spinners (refresh arrows, the account swap ring) turn with CSS only while they are shown.

## Screenshots

To refresh the README images after `npm run build:check`, run `node scripts/capture-readme.mjs`. It starts a separate offscreen instance of the check build with temporary demo data and captures the real UI over CDP. See the [capture instructions](screenshots/README.md).
