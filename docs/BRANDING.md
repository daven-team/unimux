# Unimux branding and compatibility

The product, binary, terminal identifier and MCP server are named `unimux`.
The repository and update feed are `daven-team/unimux`. Original supplied artwork
lives in `resources/branding/logo.png` and `resources/branding/banner.png`.
Both README languages use the banner. The app uses the same artwork everywhere:
`resources/icon-64.png` in the interface, `resources/icon-256.webp` on the start screen (inlined in
`src/renderer/index.html`), and `resources/icon.png`, `resources/icon.icns` and
`resources/icon.ico` (16, 24, 32, 48, 64, 128 and 256 px) as the bundle icons
(`tauri.conf.json`): the app, the macOS packages, the Windows installer, shortcuts,
Explorer and the taskbar. Only the update window draws the logo itself, because its parts
move there: `resources/update-splash/index.html` has the tile, the letter in its two parts
and the prompt as paths in the coordinates of `logo.png`. When the logo changes, they are
drawn again; `node scripts/verify-update-page.mjs --out <folder>` makes pictures of every
state of the window. Its three faces are pictures of `resources/faces`
(`splash-faces.js`, written by `npm run gen:faces`).

The exports are checked in. When the square source logo changes, regenerate all of them
from `logo.png` with the full image, rounded tile, padding and transparency preserved
(no crop and no extra mask), then build the check app (`npm run build:check`) and run
`node scripts/capture-readme.mjs` to refresh the screenshots from the real app.

Since 0.9.0 the internal identities use the new name as well. 1.2.0 (Tauri) kept them,
so installations from before the rebranding and from the Electron versions keep working:

- The Windows AppUserModelID is `com.unimux.app` (`identifier` in
  `src-tauri/crates/unimux-app/tauri.conf.json`). Development runs (`npm run dev`, the
  check build) use `com.unimux.app.dev`, so they never share the taskbar entry, icon and
  notifications with the installed app.
- The installer hooks (`src-tauri/resources/installer-hooks.nsh`) stamp `com.unimux.app`
  on the existing Start menu, desktop and pinned taskbar shortcuts on every install and
  update, so the window groups with its pin and notifications keep working. They also find
  an Electron 1.1.x install by its NSIS GUID `214279c4-b798-5d4e-848f-0b9245114cd1` (the one
  derived from the old ID `com.ajzakomator.app`), install into the same folder and remove the
  old version with its own uninstaller, keeping the data and the shortcuts. Do not change it.
- On macOS the bundle identifier stays `com.ajzakomator.app`
  (`src-tauri/crates/unimux-app/tauri.macos.conf.json`): it keeps the macOS permissions that
  are stored per bundle identifier (notifications, App Management), and the updater of
  older versions refuses an update whose `CFBundleIdentifier` differs from the running app.
  The updater accepts both identifiers, so a later release can switch the bundle to
  `com.unimux.app` once old installations no longer matter.
- The data directory is `%APPDATA%\unimux` on Windows and
  `~/Library/Application Support/unimux` on macOS. The first start of 0.9.0 or
  later moves the previous `ajzakomator` directory there
  (`src-tauri/crates/unimux-core/src/data_dir.rs`, a port of the 0.9.0 migration) before
  anything else touches it, and leaves a link at the old path (a directory junction on
  Windows, a symlink on macOS). The rename is atomic and nothing is copied or deleted: if it
  fails (locked files) the old directory is used for that run and the move is retried on the
  next start; if only the link fails it is created on a later start. An empty `unimux`
  directory without a state is moved aside as `unimux.pre-migration-<timestamp>`.
  A link at the old path that the user made to another place (data kept on another drive)
  stays the data directory and is not replaced; only the app's own link, which points to
  `unimux`, counts as migrated.
- The link keeps every old path working for update windows of older versions and for a
  downgraded build. The installer writes its `installer-done` marker into
  `$APPDATA\ajzakomator\update` while that path exists (real directory or link) and into
  `$APPDATA\unimux\update` otherwise, so it never creates the new directory before the
  migration.
- `MC_DATA_DIR` overrides the data directory for isolated development and capture
  (development and check builds only; a release build ignores it); no migration runs then.

Previously published release notes keep their historical product names and
asset filenames. Their repository links point to the renamed repository.
The changelog parser and download badge support both product names.
New release notes and packages use `unimux`.

New MCP launches use the `unimux` namespace and, for Codex cells, `UNIMUX_MCP_TOKEN` (Claude cells get the token in their per-cell MCP config file since 0.9.4). Environment
cleanup also removes the old `AJZ_MCP_TOKEN` from parent sessions. Restart or
resume an existing agent from the app to apply the new MCP launch configuration.
