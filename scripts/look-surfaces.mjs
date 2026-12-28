// The surfaces of the palette check (scripts/verify-look.mjs, 1.3.0 spec 5.1): how to open each one in the check build, the
// root whose painted colours must all be tokens, and what may paint other colours. Every restyle task appends its surfaces
// here (ids unique, `gallery` first; test/verify-look.test.ts).
//
// LookSurface = { id, root, open(page, ctx), check?(page): Promise<string[]>, close?(page, ctx, shown), allow?: string[] }
//   id     - the name used by `--only` and in the report (`<surface> <selector> <colour>`)
//   root   - a CSS selector; every visible element under it is checked
//   open   - brings the surface on screen (page: the connectPage client of scripts/tauri-app.mjs; ctx: LookContext); a surface
//            in another window returns the client of that window's page, which is then read, checked and shot instead
//   check  - optional extra checks; each returned string is reported as an offender of the surface
//   close  - optional: puts back what the next surface would not expect (shown: the client that was read); also after a failure
//   allow  - optional selectors whose elements (and their descendants) may paint colours outside the palette
// LookContext = { dataDir, scratch, project, port }
//
// Never touches the real profile: the check runs on the scratch data dir and home of verify-look.mjs.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratchHome } from './app-env.mjs';
import { closeRight, openSftp as openSftpTab, openSshList } from './demo-workspace.mjs';
import { TEAM_SHOWN } from './team-tab.mjs';
import { tid, tidStart } from './testids.mjs';
import { connectPage, sleep, waitFor } from './tauri-app.mjs';

const js = JSON.stringify;

/** The cell ids of the seeded 2x2 grid. */
export const SEED_CELLS = Object.freeze(['look-a', 'look-b', 'look-c', 'look-d']);

/**
 * The state.json of a check run: one project on the scratch git repo `ctx.project` with one 2x2 grid of shell cells and one closed
 * grid (the `dialog-history` surface), English, the sidebar open. A plain object (the caller writes it), so a surface can start from it and add what it needs.
 */
export function seedState(ctx) {
  const areas = SEED_CELLS.map((_, i) => ({ col: i % 2, row: Math.floor(i / 2), colSpan: 1, rowSpan: 1 }));
  return {
    version: 1,
    activeProjectId: 'look',
    projects: [{
      id: 'look', name: 'Look check', path: ctx.project, color: '#3b82f6', activeTabId: 'look-grid',
      tabs: [{ id: 'look-grid', name: 'Grid', layout: { cols: 2, rows: 2, areas }, cells: SEED_CELLS.map((id) => ({ id, name: id, profileId: 'shell' })) }],
      archive: [{
        id: 'look-closed', name: 'Closed grid', closedAt: Date.now() - 3600000,
        layout: { cols: 2, rows: 1, areas: areas.slice(0, 2) }, cells: [{ id: 'look-x', profileId: 'shell' }, { id: 'look-y', profileId: 'look-claude' }],
      }],
    }],
    profiles: [
      { id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' },
      // The agent profile of the `cell-start` surface (a stand-in Claude, lookEnv); no seeded cell uses it.
      { id: 'look-claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' },
    ],
    snippets: [], presets: [],
    settings: { language: 'en', agentModeIntroDismissed: true, fontSize: 12, shell: process.platform === 'win32' ? 'cmd' : 'bash', lastProfileId: 'shell', backgroundLoad: 'off' },
    sidebarCollapsed: false, snippetsOpen: false,
  };
}

/** Runs git in the scratch project (its own empty global config, a scratch author) and returns what it prints. */
function projectGit(ctx, ...args) {
  const gitConfig = join(ctx.scratch, 'gitconfig');
  writeFileSync(gitConfig, '');
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Look Check', GIT_AUTHOR_EMAIL: 'look@example.com', GIT_COMMITTER_NAME: 'Look Check', GIT_COMMITTER_EMAIL: 'look@example.com',
  };
  return execFileSync('git', ['-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false', ...args], { cwd: ctx.project, env, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

/** Makes `ctx.project` a git repository with one commit. */
export function initProjectRepo(ctx) {
  mkdirSync(ctx.project, { recursive: true });
  writeFileSync(join(ctx.project, 'README.md'), '# Look check\n\nA scratch project for the palette check.\n');
  projectGit(ctx, 'init', '-q', '-b', 'main');
  projectGit(ctx, 'add', 'README.md');
  projectGit(ctx, 'commit', '-q', '-m', 'Add the readme');
}

/**
 * The extra environment of a check run (verify-look.mjs passes it to launchApp): a stand-in `claude` in the scratch dir that
 * answers `--version` and then stays silent, so an agent cell keeps its start card (CellStartCard.tsx) on screen.
 * UNIMUX_CLAUDE_PATH points the CLI detection at it; the real CLI is never started.
 */
export function lookEnv(ctx) {
  const dir = join(ctx.scratch, 'agents');
  mkdirSync(dir, { recursive: true });
  const script = join(dir, 'claude-standin.mjs');
  writeFileSync(script, [
    "if (process.argv[2] === '--version') { console.log('2.1.318 (Claude Code)'); process.exit(0); }",
    'setInterval(() => {}, 1 << 30);',
  ].join('\n'));
  if (process.platform === 'win32') {
    const cmd = join(dir, 'claude.cmd');
    writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    return { UNIMUX_CLAUDE_PATH: cmd };
  }
  const sh = join(dir, 'claude');
  writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(sh, 0o755);
  return { UNIMUX_CLAUDE_PATH: sh };
}

/** The conversation of the `dialog-conv-export` surface (`seedConversation` writes it into the scratch home). */
const LOOK_SESSION = '0b8f3c1e-6a52-4d7b-9c1f-2e5a7d904b13';

/** Writes one short Claude conversation of the scratch project into the scratch home of the check run. */
function seedConversation(ctx) {
  const dir = join(scratchHome(ctx.scratch).home, '.claude', 'projects', ctx.project.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const base = { isSidechain: false, cwd: ctx.project, sessionId: LOOK_SESSION };
  const say = (role, uuid, content) => ({ ...base, type: role, uuid, timestamp: '2026-10-24T09:00:00.000Z', message: { role, content, ...(role === 'assistant' ? { model: 'claude-opus-5-5' } : {}) } });
  writeFileSync(join(dir, `${LOOK_SESSION}.jsonl`), `${[
    say('user', 'u1', 'Check the palette of this window.'),
    say('assistant', 'a1', [{ type: 'text', text: 'Every colour comes from the tokens.' }]),
  ].map((l) => JSON.stringify(l)).join('\n')}\n`);
}

/** Gives the keyboard focus to the seeded cell `id` (a press on its card marks it focused, CellView.markFocused). */
export async function focusCell(page, id) {
  await page.evaluate(`(() => {
    const card = document.querySelector('[data-cell-id="' + ${js(id)} + '"]');
    card?.querySelector('[data-testid="cell-name"]')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    return true;
  })()`);
  await waitFor(page, `document.querySelector('[data-cell-id="' + ${js(id)} + '"]')?.dataset.state === 'focused'`, 10000, `cell ${id} focused`);
  await settle(page);
}

/** The origin of the app page (`http://tauri.localhost` on Windows, `tauri://localhost` on macOS). */
export const appOrigin = (page) => new URL(page.target.url).origin;

/** Waits until the page has finished loading, its fonts are in and two frames have been painted. */
export async function settle(page) {
  await waitFor(page, `document.readyState === 'complete'`, 30000, 'the page load');
  await page.evaluate(`document.fonts.ready.then(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(true)))))`);
  await sleep(100);
}

/**
 * Loads `index.html` with `query` (for example `?gallery=1`, or '' for the app) unless the page is already there. A page whose store
 * a surface replaced (`breakStore`) is loaded again.
 */
export async function navigate(page, query) {
  const current = await page.evaluate('location.pathname + location.search');
  const wanted = `/index.html${query}`;
  if (await page.evaluate('window.__lookStale === true')) {
    await page.send('Page.reload');
    await waitFor(page, `!window.__lookStale && !!window.__mc && document.readyState === 'complete'`, 60000, 'the page loaded again');
  }
  if (current === wanted || (query === '' && current === '/')) return;
  await page.send('Page.navigate', { url: `${appOrigin(page)}${wanted}` });
  await waitFor(page, `location.search === ${js(query)} && document.readyState === 'complete'`, 60000, `index.html${query}`);
}

/**
 * Opens the main app window (not the gallery), closes the palette, the tab switcher, the dialogs, the team panel and the Settings page an earlier
 * surface left open, puts the grid in front of a file tab and waits for the seeded grid's cells.
 */
export async function openApp(page) {
  await navigate(page, '');
  await waitFor(page, `document.querySelectorAll('[data-cell-id]').length >= ${SEED_CELLS.length}`, 60000, 'the seeded grid');
  await page.evaluate(`(() => {
    if (document.querySelector(${js(tid('dialog-tab-switcher'))})) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    window.__mc.useStore.getState().setUi({ palette: false, modal: null, dialog: null, install: null, settingsActive: false });
    window.__mc.useFileStore.setState({ activeFileId: null });
    // A dialog that keeps its own state (clone, publish) is not in the store: its close button ends it.
    document.querySelector('[data-testid^="dialog-"][data-testid$="-close"]')?.click();
    for (const d of window.__mc.mcpDialogs.dialogQueue()) window.__mc.mcpDialogs.dropDialog(d.id);
    return true;
  })()`);
  await closeDetail(page);
  await waitFor(page, `!document.querySelector(${js(tidStart('dialog-'))})`, 10000, 'no overlay').catch(async (error) => {
    const left = await page.evaluate(`[...document.querySelectorAll(${js(tidStart('dialog-'))})].map((e) => e.dataset.testid).filter((id, i, all) => !all.some((other) => id !== other && id.startsWith(other + '-'))).join(', ')`);
    throw new Error(`${error.message} (left: ${left})`);
  });
  await settle(page);
}

/** Puts away what the right panel shows about one thing (a connection, a key, a host) with the panel's own button. */
async function closeDetail(page) {
  const detail = `document.querySelector(${js(tid('right-panel-detail'))})`;
  if (!(await page.evaluate(`!!${detail}`))) return;
  await page.evaluate(`((document.querySelector(${js(tid('right-panel-back'))}) ?? document.querySelector(${js(tid('right-panel-close'))})).click(), true)`);
  await waitFor(page, `!${detail}`, 10000, 'the detail on the right put away');
}

/** Takes away the grids a surface added and brings the seeded one to the front (`openApp` waits for its cells). */
async function onlyGrid(page) {
  await page.evaluate(`(window.__mc.useStore.getState().update((st) => ({
    ...st, projects: st.projects.map((p) => (p.id === 'look' ? { ...p, activeTabId: 'look-grid', tabs: p.tabs.filter((t) => t.id === 'look-grid') } : p)),
  })), true)`);
}

/**
 * Page-side source of `token(name)`: the computed colour of a colour token (a probe element takes it as its colour), for the
 * `check` of a surface to compare computed colours with.
 */
const TOKEN_PROBE = `const token = (name) => {
  const probe = document.createElement('span');
  probe.style.color = 'var(' + name + ')';
  document.body.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
};`;

/** Page-side source of `cutOff(root)`: a line for every one-line text under `root` (it clips its width) that loses its lower part. Words only a screen reader gets are clipped to nothing on purpose. */
const CUT_OFF = `const cutOff = (root) => [...root.querySelectorAll('span, strong, h2, h3')]
  .filter((el) => el.clientHeight > 0 && getComputedStyle(el).overflowY === 'hidden' && getComputedStyle(el).clip !== 'rect(0px, 0px, 0px, 0px)' && el.scrollHeight > el.clientHeight + 1)
  .map((el) => '"' + el.textContent + '" is cut off at the bottom');`;

/**
 * Page-side checks shared by the two top-anchored dialogs: the dialog `selector` starts 12 vh from the top and stays in the window, its
 * listbox has rows and exactly one selected option, painted --accent-soft. Pushes the problems onto `out`.
 */
const TOP_DIALOG_CHECK = `const checkTopDialog = (name, selector, out) => {
  const dialog = document.querySelector(selector);
  if (!dialog) { out.push(name + ' is missing'); return; }
  const box = dialog.getBoundingClientRect();
  if (Math.abs(box.top - innerHeight * 0.12) > 1) out.push(name + ' starts at ' + box.top + 'px, not 12vh (' + innerHeight * 0.12 + 'px)');
  if (box.bottom > innerHeight) out.push(name + ' ends below the window');
  const options = [...dialog.querySelectorAll('[role="listbox"] [role="option"]')];
  const selected = options.filter((o) => o.getAttribute('aria-selected') === 'true');
  if (options.length < 2) out.push(name + ' has ' + options.length + ' rows');
  if (selected.length !== 1) out.push(name + ' has ' + selected.length + ' selected rows');
  else {
    const fill = getComputedStyle(selected[0].parentElement).backgroundColor;
    if (fill !== token('--accent-soft')) out.push('the selected row of ' + name + ' is ' + fill + ', not --accent-soft');
  }
};`;

/**
 * Opens an app dialog of Modals.tsx: `ui` is the page-side source of the `setUi` patch (the store is the only way in that needs no
 * menu), `testId` the dialog to wait for.
 */
async function openDialog(page, ui, testId) {
  await openApp(page);
  await page.evaluate(`(window.__mc.useStore.getState().setUi(${ui}), true)`);
  await waitFor(page, `!!document.querySelector(${js(tid(testId))})`, 10000, testId);
  await settle(page);
  await sleep(200); // The field and button colours have a short transition.
}

/**
 * Replaces the state in the store of the page only (`patch`: page-side source of a function from the state to the new one) for a
 * screen the seeded state never shows, and waits for `testId`. The core keeps its state: the next surface loads the page again.
 */
async function breakStore(page, patch, testId) {
  await openApp(page);
  await page.evaluate(`(() => {
    window.__lookStale = true;
    try { window.__mc.useStore.setState((st) => ({ s: (${patch})(st.s) })); } catch { /* a listener met the broken state; the screen is waited for below */ }
    return true;
  })()`);
  await waitFor(page, `!!document.querySelector(${js(tid(testId))})`, 20000, testId);
  await settle(page);
}

/**
 * Page-side checks shared by the app dialogs: `testId` is a named modal dialog inside the window, on --surface-popover, and `focusId`
 * (a data-testid or an id) has the focus.
 */
const checkDialog = (page, testId, focusId) => page.evaluate(`(() => {
  ${TOKEN_PROBE}
  const out = [];
  const dialog = document.querySelector(${js(tid(testId))});
  if (!dialog) return [${js(`${testId} is missing`)}];
  if (dialog.getAttribute('role') !== 'dialog' || dialog.getAttribute('aria-modal') !== 'true') out.push('not a modal dialog');
  if (!dialog.querySelector('h2')?.textContent) out.push('no title');
  const box = dialog.getBoundingClientRect();
  if (box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth) out.push('the dialog leaves the window');
  const fill = getComputedStyle(dialog).backgroundColor;
  if (fill !== token('--surface-popover')) out.push('the dialog is ' + fill + ', not --surface-popover');
  const focus = document.activeElement;
  if (${js(focusId)} && focus?.dataset.testid !== ${js(focusId)} && focus?.id !== ${js(focusId)}) out.push('the focus is on ' + (focus?.dataset.testid || focus?.id || focus?.tagName));
  return out;
})()`);

/**
 * The install window opened from the dialog `testId` (what its "Install" sets in the store) is on top of it: a press in its middle
 * and on its cancel button reaches it. Closes it again; nothing is installed.
 */
async function checkInstallOver(page, testId) {
  await page.evaluate(`(window.__mc.useStore.getState().setUi({ install: { cli: 'claude', locked: false } }), true)`);
  await waitFor(page, `!!document.querySelector(${js(tid('dialog-install-cancel'))})`, 10000, 'the install window');
  await settle(page);
  const out = await page.evaluate(`(() => {
    const out = [];
    const install = document.querySelector(${js(tid('dialog-install'))});
    const cancel = install.querySelector(${js(tid('dialog-install-cancel'))});
    for (const [name, el] of [['the install window', install], ['its cancel button', cancel]]) {
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      if (!hit || !el.contains(hit)) out.push(name + ' is covered by ' + (hit?.closest('[data-testid]')?.dataset.testid || hit?.tagName));
    }
    if (!install.contains(document.activeElement)) out.push('the install window does not have the focus');
    return out;
  })()`);
  await page.evaluate(`(window.__mc.useStore.getState().setUi({ install: null }), true)`);
  await waitFor(page, `!document.querySelector(${js(tid('dialog-install'))}) && !!document.querySelector(${js(tid(testId))})`, 10000, 'the install window closed');
  await settle(page);
  return out;
}

/** Opens the find bar of the first seeded terminal with its shortcut, pressed in the terminal. */
async function openFindBar(page) {
  const mac = process.platform === 'darwin';
  const inCard = `document.querySelector('[data-cell-id="' + ${js(SEED_CELLS[0])} + '"]')?.contains(document.activeElement)`;
  await page.evaluate(`(window.__mc.terminals.focus(${js(SEED_CELLS[0])}), true)`);
  await waitFor(page, inCard, 10000, 'the keyboard in the first terminal');
  await page.evaluate(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', shiftKey: true, ctrlKey: ${!mac}, metaKey: ${mac}, bubbles: true, cancelable: true })), true)`);
  await waitFor(page, `!!document.querySelector(${js(tid('find-widget'))})`, 10000, 'the find bar');
}

/** The files of the Files, editor, preview and find surfaces, in a folder of the scratch repo that Git leaves out (no change marks). */
const LOOK_FILES = Object.freeze({
  'catalog.ts': [
    '// A small catalog for the palette check.',
    'export interface Product { id: number; name: string; tags?: string[] }',
    '',
    'const LIMIT = 20;',
    '',
    'export function findProducts(items: Product[], query: string): Product[] {',
    "  const pattern = new RegExp(query, 'i');",
    '  return items.filter((item) => pattern.test(item.name) && item.id !== null).slice(0, LIMIT);',
    '}',
    '',
  ].join('\n'),
  'guide.md': [
    '# Guide', '', 'A page with every **Markdown** element, some `inline code` and a [link](https://example.com).', '',
    '## Steps', '', '- [x] Read the guide', '- [ ] Change the *catalog*', '', '1. First', '2. Second', '',
    '### Notes', '', '> A quote with [another link](catalog.ts).', '',
    '```ts', 'const LIMIT = 20; // products', '```', '',
    '| Name | Count |', '| :--- | ---: |', '| One | 1 |', '| Two | 2 |', '', '---', '',
    '<details open><summary>More</summary>The rest of the page.</details>', '',
  ].join('\n'),
});

/** Writes LOOK_FILES into `look-files/` of the scratch project and keeps the folder out of its Git status. */
function seedFiles(ctx) {
  const dir = join(ctx.project, 'look-files');
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(LOOK_FILES)) writeFileSync(join(dir, name), text);
  const info = join(ctx.project, '.git', 'info');
  mkdirSync(info, { recursive: true });
  writeFileSync(join(info, 'exclude'), 'look-files/\n');
}

/** Opens one of LOOK_FILES in a file tab and waits for `selector` inside it. */
async function openLookFile(page, ctx, name, selector) {
  seedFiles(ctx);
  await openApp(page);
  // A panel an earlier surface left open makes the editor narrow, and its buttons go into the menu.
  await closeRight(page);
  await page.evaluate(`window.__mc.files.openFile('look', ${js(`look-files/${name}`)}).then(() => true)`);
  await waitFor(page, `!!document.querySelector(${js(`${tid('file-editor')} ${selector}`)})`, 20000, `the tab of ${name}`);
  await settle(page);
  await sleep(200); // The chosen segment's colours have a short transition.
}

/** Brings the scratch repo to three commits (the last one tagged) and one change with added and removed lines. */
function seedGit(ctx) {
  const readme = join(ctx.project, 'README.md');
  const steps = [['Describe the palette', 'Every colour is a token.\n'], ['Describe the surfaces', 'Every surface is checked.\n']];
  const text = ['# Look check\n\nA scratch project for the palette check.\n'];
  const commits = Number(projectGit(ctx, 'rev-list', '--count', 'HEAD'));
  steps.forEach(([subject, line], i) => {
    text.push(line);
    if (commits > i + 1) return;
    writeFileSync(readme, text.join('\n'));
    projectGit(ctx, 'add', 'README.md');
    projectGit(ctx, 'commit', '-q', '-m', subject);
    if (i === steps.length - 1) projectGit(ctx, 'tag', 'v1.0');
  });
  writeFileSync(readme, text.join('\n').replace(steps[1][1], 'Every surface is checked over CDP.\nA new line.\n'));
}

/** Opens the Git panel on the seeded repository (seedGit): the list of commits, not the details of one. */
async function openGit(page, ctx) {
  seedGit(ctx);
  await openApp(page);
  const tile = tid('rail-tile-git');
  await waitFor(page, `!!document.querySelector(${js(tile)})`, 20000, 'the Git tile');
  if (!await page.evaluate(`document.querySelector(${js(tile)}).getAttribute('aria-selected') === 'true' && !window.__mc.useStore.getState().s.sidebarCollapsed`)) {
    await page.evaluate(`(document.querySelector(${js(tile)}).click(), true)`);
  }
  await waitFor(page, `!!document.querySelector(${js(tid('git-changes'))})`, 20000, 'the Git panel');
  await page.evaluate(`(document.querySelector(${js(`${tid('git-details')} button`)})?.click(), true)`);
  await waitFor(page, `document.querySelectorAll(${js(tidStart('git-commit-'))}).length === 3 && !!document.querySelector(${js(tid('git-change-README.md'))})`, 20000, 'three commits and one change');
  await settle(page);
  await sleep(200); // The colours of the buttons have a short transition.
}

/** Opens a dialog of the Git panel from its "..." menu. */
async function openGitDialog(page, ctx, item, testId) {
  await openGit(page, ctx);
  await page.evaluate(`(document.querySelector(${js(tid('git-more'))}).click(), true)`);
  await waitFor(page, `!!document.querySelector(${js(tid(item))})`, 10000, item);
  await page.evaluate(`(document.querySelector(${js(tid(item))}).click(), true)`);
  await waitFor(page, `!!document.querySelector(${js(tid(testId))})`, 10000, testId);
  await settle(page);
  await sleep(200);
}

/** What may paint other colours in the file surfaces: the file-type marks (theme/brandColors.ts) and the luminance of SVG masks. */
const FILE_MARKS = ['.file-type-icon', 'mask'];

// ── databases (plan 02 DS-6.4) ──

/** The sample tables of the scratch Postgres and SQLite databases. */
const LOOK_TABLE = "CREATE TABLE products (id int PRIMARY KEY, name text NOT NULL, stock int, note text); INSERT INTO products VALUES (1, 'Desk lamp', 12, NULL), (2, 'Wall shelf', 4, 'last pieces'), (3, 'Office chair', 31, NULL);";

/** Starts a local test server of scripts/ and answers its JSON line (port, password). It never holds the check open and dies with it (only its own PID). */
async function startServer(script, args) {
  const child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  process.once('exit', () => { try { child.kill(); } catch { /* it already ended */ } });
  const info = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`${script} did not start`)), 40000);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`${script} exited (${code})`)); });
    child.stdout.on('data', (d) => { buf += d; const nl = buf.indexOf('\n'); if (nl >= 0) { clearTimeout(timer); resolve(JSON.parse(buf.slice(0, nl))); } });
  });
  child.stdout.destroy();
  child.unref();
  return info;
}

/** The three saved connections of the database surfaces (made once per check run): Postgres, Redis and a SQLite file. */
let databases = null;
const lookDatabases = (page, ctx) => (databases ??= (async () => {
  const [{ port: pg }, { port: redis }] = await Promise.all([
    startServer('scripts/pg-test-server.mjs', ['--sql', LOOK_TABLE]),
    startServer('scripts/redis-test-server.mjs', ['--seed', '20']),
  ]);
  const file = join(ctx.scratch, 'look.sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(file);
  sqlite.exec(LOOK_TABLE);
  sqlite.close();
  const save = async (input) => {
    const saved = await page.evaluate(`window.mc.db.saveConnection(${js({ tls: 'disable', ssh: null, readOnly: false, ...input })}, { keep: true })`);
    if (!saved.ok) throw new Error(`the ${input.name} connection was not saved (${saved.error})`);
    return saved.connection.id;
  };
  return {
    pg: await save({ kind: 'postgres', name: 'look pg', color: '#3b82f6', host: '127.0.0.1', port: pg, user: 'postgres', database: 'postgres' }),
    sqlite: await save({ kind: 'sqlite', name: 'look sqlite', host: '', port: 0, user: '', path: file, readOnly: true }),
    redis: await save({ kind: 'redis', name: 'look redis', color: '#e5534b', host: '127.0.0.1', port: redis, user: '', dbIndex: 0 }),
  };
})());

const DB_ROWS = `${tid('db-tree')} [role=treeitem]`;
/** The row of the database tree named `name` (page side). */
const dbRow = (name) => `[...document.querySelectorAll(${js(DB_ROWS)})].find((r) => r.querySelector(${js(tid('db-name'))})?.textContent === ${js(name)})`;
const DB_TAB = `${tidStart('db-tab-')}:not([hidden])`;

/** Shows the database panel with the saved connections and unfolds `connection` until its row `child` is there. */
async function openDbPanel(page, ctx, connection, child) {
  await openApp(page);
  const ids = await lookDatabases(page, ctx);
  if (!(await page.evaluate(`!!document.querySelector(${js(tid('db-panel'))})`))) await page.evaluate(`(document.querySelector(${js(tid('rail-tile-db'))}).click(), true)`);
  await waitFor(page, `!!${dbRow(connection)}`, 20000, `the connection ${connection}`);
  if (!(await page.evaluate(`!!${dbRow(child)}`))) await page.evaluate(`(${dbRow(connection)}.click(), true)`);
  await waitFor(page, `!!${dbRow(child)}`, 30000, `${child} under ${connection}`);
  await settle(page);
  return ids;
}

/** Opens the key browser of the Redis connection and waits for its keys. */
async function openRedisKeys(page, ctx) {
  await openApp(page);
  const ids = await lookDatabases(page, ctx);
  if (await page.evaluate(`!!document.querySelector(${js(tid('redis-dialog'))})`)) {
    await page.evaluate(`(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })), true)`);
    await waitFor(page, `!document.querySelector(${js(tid('redis-dialog'))})`, 10000, 'the Redis dialog closed');
  }
  await page.evaluate(`(window.__mc.redis.openRedisTab(${js(ids.redis)}, 'keys', 0), true)`);
  await waitFor(page, `!!document.querySelector(${js(`${tid('redis-browser')} ${tidStart('redis-key-')}`)})`, 30000, 'the Redis keys');
  await settle(page);
}

// ── SSH and SFTP (plan 02 DS-6.5) ──

/** The two saved hosts of the SSH surfaces: `web-1` serves a folder over SFTP, the key of `db-1` is never answered (`ssh-connect`). */
const SSH_HOSTS = Object.freeze({ web: '5f0c2a51-7d1e-4b7a-8f46-0d9a4c1b7e21', db: '9b3e6d74-2c85-4f0b-a1d3-6e57c8f20a94' });
let sshServers = null;
const lookSshHosts = (page, ctx) => (sshServers ??= (async () => {
  const remote = join(ctx.scratch, 'remote');
  mkdirSync(join(remote, 'home', 'alice', 'site'), { recursive: true });
  writeFileSync(join(remote, 'home', 'alice', 'readme.txt'), 'A scratch file for the palette check.\n');
  const [web, db] = await Promise.all([
    startServer('scripts/ssh-test-server.mjs', ['--sftp-root', remote, '--sftp-home', '/home/alice']),
    startServer('scripts/ssh-test-server.mjs', []),
  ]);
  const host = (id, label, port, extra) => ({ id, label, address: '127.0.0.1', port, username: 'alice', createdAt: 1, updatedAt: 1, ...extra });
  const hosts = [host(SSH_HOSTS.web, 'web-1', web.port, { color: '#3b82f6', tags: ['prod'] }), host(SSH_HOSTS.db, 'db-1', db.port, { group: 'Servers' })];
  await page.evaluate(`(window.__mc.useStore.getState().update((s) => ({ ...s, sshHosts: ${js(hosts)}, sftp: { ...s.sftp, localPath: ${js(ctx.project)} } })), true)`);
  return { password: web.password };
})());

/** Shows the hosts of the SSH panel. */
async function openHosts(page, ctx) {
  await openApp(page);
  await lookSshHosts(page, ctx);
  await openSshList(page);
  await settle(page);
}

const REMOTE_ROW = `${tid('sftp-pane-remote')} ${tidStart('sftp-row-remote-')}`;

/** The SFTP tab with `web-1` connected (the first call signs in: the key once, the password of the test server). */
async function openSftp(page, ctx) {
  await openApp(page);
  const { password } = await lookSshHosts(page, ctx);
  await openSftpTab(page);
  await settle(page);
  if (!(await page.evaluate(`!!document.querySelector(${js(REMOTE_ROW)})`))) {
    const pick = `document.querySelector(${js(`${tid('sftp-host-option')}[data-host-id="${SSH_HOSTS.web}"]`)})`;
    await waitFor(page, `!!${pick}`, 10000, 'the host picker');
    await page.evaluate(`(${pick}.click(), true)`);
    const once = `document.querySelector(${js(`${tid('sftp-prompt')} ${tid('ssh-hostkey-once')}`)})`;
    await waitFor(page, `!!${once}`, 20000, 'the host key question');
    await page.evaluate(`(${once}.click(), true)`);
    const field = `document.querySelector(${js(`${tid('sftp-prompt')} input[type=password]`)})`;
    await waitFor(page, `!!${field}`, 20000, 'the password question');
    await page.evaluate(`(() => {
      const input = ${field};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${js(password)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await settle(page);
    await page.evaluate(`(document.querySelector(${js(`${tid('sftp-prompt')} button[type=submit]`)}).click(), true)`);
  }
  await waitFor(page, `!!document.querySelector(${js(REMOTE_ROW)}) && !!document.querySelector(${js(tidStart('sftp-row-local-'))})`, 30000, 'both SFTP panes');
  await settle(page);
}

/** The Settings sections of the look check, in nav order: a surface `settings-<id>` each (settings/registry.ts). */
const SETTINGS_SECTIONS = ['general', 'appearance', 'chat', 'alerts', 'shortcuts', 'providers', 'terminal', 'advanced'];

/** Opens the Settings page on `section` and waits for its rows. */
async function openSettings(page, section) {
  await openApp(page);
  await page.evaluate(`(window.__mc.useStore.getState().setUi({ settingsActive: true }), true)`);
  const tab = tid(`settings-section-${section}`);
  await waitFor(page, `!!document.querySelector(${js(tab)})`, 15000, 'the Settings page');
  await page.evaluate(`(document.querySelector(${js(tab)}).click(), true)`);
  await waitFor(page, `document.querySelector(${js(tab)}).getAttribute('aria-selected') === 'true' && !!document.querySelector('[data-settings-row^="${section}."]')`, 20000, `the ${section} settings`);
  await waitFor(page, `!document.querySelector(${js(`${tid('settings-page')} .ui-skeleton`)})`, 30000, `the lists of the ${section} settings`);
  await settle(page);
  await sleep(200); // The controls have a short colour transition.
}

/**
 * Page-side checks shared by the Settings sections: the page on --surface-page, every card on --surface-card, fields and selects
 * on --surface-field, switches on the accent or the track, no 1.2.8 control left, no setting wider than its card and the names of
 * the settings of a card in one line. A row that is one button reaches into the padding of its card, never over its edge.
 */
const checkSettings = (page, section) => page.evaluate(`(() => {
  ${TOKEN_PROBE}
  ${CUT_OFF}
  const root = document.querySelector(${js(tid('settings-page'))});
  const out = cutOff(root);
  const fill = (el) => getComputedStyle(el).backgroundColor;
  const expectFill = (selector, tokens) => {
    for (const el of root.querySelectorAll(selector)) if (!tokens.some((name) => fill(el) === token(name))) out.push((el.id || el.dataset.testid || selector) + ' is ' + fill(el) + ', not ' + tokens.join(' or '));
  };
  if (fill(root) !== token('--surface-page')) out.push('the page is ' + fill(root) + ', not --surface-page');
  expectFill(${js(tid('settings-card'))}, ['--surface-card']);
  expectFill('[class~="ui-input"], [class~="ui-select"]', ['--surface-field']);
  expectFill('[role="switch"][aria-checked="true"]', ['--accent']);
  expectFill('[role="switch"][aria-checked="false"]', ['--surface-track']);
  for (const el of root.querySelectorAll('[class~="btn"], [class~="setting-switch"], [class~="input"], [class~="textarea"]')) out.push('a 1.2.8 control: ' + (el.id || el.textContent.trim() || el.className));
  for (const row of root.querySelectorAll('[data-settings-row^="${section}."]')) {
    const only = row.children.length === 1 && row.firstElementChild.matches('button') ? row.firstElementChild : null;
    const card = row.closest(${js(tid('settings-card'))});
    const isWide = only && card
      ? only.getBoundingClientRect().right > card.getBoundingClientRect().right || only.getBoundingClientRect().left < card.getBoundingClientRect().left || only.scrollWidth > only.clientWidth + 1
      : row.scrollWidth > row.clientWidth + 1;
    if (isWide) out.push(row.dataset.settingsRow + ' is wider than its card');
  }
  for (const card of root.querySelectorAll(${js(tid('settings-card'))})) {
    const names = [...card.querySelectorAll(${js(tid('setting-name'))})]
      .filter((el) => el.closest('[data-settings-row]')?.parentElement.parentElement === card && el.getClientRects().length > 0);
    const lefts = names.map((el) => el.getBoundingClientRect().left);
    if (Math.max(...lefts) - Math.min(...lefts) > 0.5) out.push('the names of the settings are not in one line: ' + names.map((el, i) => el.textContent + ' ' + lefts[i]).join(', '));
  }
  return out;
})()`);

/** Page-side source: the windows of detached tabs in the state (shared/detached.ts). */
const DETACHED_WINDOWS = `(window.__mc.useStore.getState().s.detachedWindows ?? [])`;

/**
 * Moves the tab `key` (`file:<id>` or `grid:<id>`) to a new window the way its menu does and connects to the page of that window by
 * its DevTools target id (the target URL carries `?detached=<window id>`).
 */
async function openDetached(page, ctx, key) {
  const moved = await page.evaluate(`window.__mc.detach.detachKey(${js(key)}, 'menu')`);
  if (!moved) throw new Error(`${key} did not go to its own window`);
  const id = await waitFor(page, `${DETACHED_WINDOWS}[0]?.id`, 20000, 'the detached window in the state');
  const deadline = Date.now() + 30000;
  for (;;) {
    const list = await fetch(`http://127.0.0.1:${ctx.port}/json/list`).then((r) => r.json()).catch(() => []);
    const target = list.find((t) => t.type === 'page' && URL.canParse(t.url) && new URL(t.url).searchParams.get('detached') === id);
    if (target) return connectPage(ctx.port, { match: target.id });
    if (Date.now() > deadline) throw new Error(`no page for the detached window ${id}`);
    await sleep(250);
  }
}

/** @type {Array<{ id: string; root: string; open(page: any, ctx: any): Promise<any>; check?(page: any): Promise<string[]>; close?(page: any, ctx: any, shown: any): Promise<void>; allow?: string[] }>} */
export const SURFACES = [
  {
    id: 'gallery',
    root: tid('ui-gallery'),
    async open(page) {
      await navigate(page, '?gallery=1');
      await waitFor(page, `!!document.querySelector(${js(tid('ui-gallery'))})`, 60000, 'the gallery');
      await settle(page);
    },
  },
  {
    // Plan 02 CL-2.2: the grid ground, the gap between the cards and the header height.
    id: 'grid',
    root: '.terminal-workspace',
    async open(page) {
      await openApp(page);
    },
    async check(page) {
      return page.evaluate(`(() => {
        const out = [];
        const gap = getComputedStyle(document.documentElement).getPropertyValue('--cell-gap').trim();
        const card = (id) => document.querySelector('[data-cell-id="' + id + '"]')?.getBoundingClientRect();
        const a = card(${js(SEED_CELLS[0])}), b = card(${js(SEED_CELLS[1])});
        if (!a || !b) out.push('the first two cell cards are missing');
        else if (Math.abs(b.left - a.right - parseFloat(gap)) > 0.5) out.push('the cards are ' + (b.left - a.right) + 'px apart, --cell-gap is ' + gap);
        for (const head of document.querySelectorAll('[data-testid^="cell-head-"]')) {
          const h = head.getBoundingClientRect().height;
          if (Math.abs(h - 34) > 0.5) out.push(head.dataset.testid + ' is ' + h + 'px high, not 34px');
        }
        return out;
      })()`);
    },
  },
  {
    // Plan 02 CL-2.3: the cell card (header, avatar, status badge, actions, frame) of a focused cell. The terminal inside
    // draws in its own theme (the ANSI palette of the terminal theme), so only the chrome around it is checked; the masks of
    // the status marks hold luminance (white keeps, black cuts out), not paint.
    id: 'cell',
    root: `[data-cell-id="${SEED_CELLS[0]}"]`,
    allow: ['.term-host', 'mask'],
    async open(page) {
      await openApp(page);
      await focusCell(page, SEED_CELLS[0]);
    },
    async check(page) {
      return page.evaluate(`(() => {
        const out = [];
        const card = document.querySelector('[data-cell-id="' + ${js(SEED_CELLS[0])} + '"]');
        const head = card?.querySelector('[data-testid^="cell-head-"]');
        if (!card || !head) return ['the focused cell card or its header is missing'];
        const h = head.getBoundingClientRect().height;
        if (Math.abs(h - 34) > 0.5) out.push(head.dataset.testid + ' is ' + h + 'px high, not 34px');
        // The resolved --accent: a probe element takes it as its colour.
        const probe = document.createElement('span');
        probe.style.color = 'var(--accent)';
        document.body.appendChild(probe);
        const accent = getComputedStyle(probe).color;
        probe.remove();
        const frame = card.querySelector('[data-testid="cell-frame"]');
        const border = frame ? getComputedStyle(frame).borderTopColor : 'none';
        if (border !== accent) out.push('the focused card border is ' + border + ', --accent is ' + accent);
        return out;
      })()`);
    },
  },
  {
    // Plan 02 CL-2.3: the start card of a new agent cell. The last seeded cell switches to the stand-in Claude profile
    // (lookEnv); the stand-in never draws, so the card stays in its starting state.
    id: 'cell-start',
    root: `[data-cell-id="${SEED_CELLS[3]}"] [data-testid="cell-start"]`,
    async open(page) {
      await openApp(page);
      await page.evaluate(`(window.__mc.actions.changeCellProfile(${js(SEED_CELLS[3])}, 'look-claude'), true)`);
      await waitFor(page, `!!document.querySelector('[data-cell-id="' + ${js(SEED_CELLS[3])} + '"] [data-testid="cell-start"]')`, 30000, 'the start card');
      await settle(page);
    },
  },
  {
    // Plan 02 CL-2.4: the title bar (logo, menu bar, the panel toggles) on the chrome surface with its subtle bottom line; the
    // buttons keep the title bar height of the controls (--control-h-md).
    id: 'titlebar',
    root: tid('titlebar'),
    async open(page) {
      await openApp(page);
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        const bar = document.querySelector('[data-testid="titlebar"]');
        if (!bar) return ['the title bar is missing'];
        const css = getComputedStyle(bar);
        if (css.backgroundColor !== token('--surface-chrome')) out.push('the title bar is ' + css.backgroundColor + ', --surface-chrome is ' + token('--surface-chrome'));
        if (css.borderBottomColor !== token('--border-subtle')) out.push('the title bar line is ' + css.borderBottomColor + ', --border-subtle is ' + token('--border-subtle'));
        const height = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-h-md'));
        for (const id of ['titlebar-search', 'titlebar-sidebar', 'titlebar-settings']) {
          const h = [...bar.querySelectorAll('[data-testid]')].find((el) => el.dataset.testid === id)?.getBoundingClientRect().height;
          if (h === undefined) out.push(id + ' is missing');
          else if (Math.abs(h - height) > 0.5) out.push(id + ' is ' + h + 'px high, not ' + height + 'px');
        }
        if (![...bar.querySelectorAll('[role="menubar"] button')].some((b) => b.classList.contains('ui-button'))) out.push('the menu bar titles are not Buttons');
        return out;
      })()`);
    },
  },
  {
    // Plan 02 CL-2.4: the workspace tabs strip on the chrome surface: tabs without pills (--radius-sm), the active one on
    // --surface-card in --text-primary, the others in --text-secondary. The icon of a grid may show the user's own colour; the
    // masks of the status marks hold luminance, not paint (as in the `cell` surface).
    id: 'workspace-tabs',
    root: tid('workspace-tabs'),
    allow: [tid('tab-project'), '[data-user-color]', 'mask'],
    async open(page) {
      await openApp(page);
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        const strip = document.querySelector('[data-testid="workspace-tabs"]');
        if (!strip) return ['the workspace tabs strip is missing'];
        if (getComputedStyle(strip).backgroundColor !== token('--surface-chrome')) out.push('the strip is ' + getComputedStyle(strip).backgroundColor + ', not --surface-chrome');
        const tabs = [...strip.querySelectorAll('[data-workspace-id]')];
        const active = tabs.find((t) => t.getAttribute('aria-selected') === 'true');
        if (!active) out.push('no active tab');
        else {
          const css = getComputedStyle(active);
          if (css.backgroundColor !== token('--surface-card')) out.push('the active tab is ' + css.backgroundColor + ', not --surface-card');
          if (css.color !== token('--text-primary')) out.push('the active tab text is ' + css.color + ', not --text-primary');
          const radius = getComputedStyle(document.documentElement).getPropertyValue('--radius-sm').trim();
          if (css.borderTopLeftRadius !== radius) out.push('the active tab radius is ' + css.borderTopLeftRadius + ', not --radius-sm ' + radius);
        }
        for (const tab of tabs) {
          if (tab === active || tab.dataset.kind === 'detached') continue;
          if (getComputedStyle(tab).color !== token('--text-secondary')) out.push(tab.dataset.testid + ' text is ' + getComputedStyle(tab).color + ', not --text-secondary');
        }
        return out;
      })()`);
    },
  },
  {
    // The bar at the bottom (the version, "What's new") on the chrome surface with its subtle top line.
    id: 'statusbar',
    root: tid('statusbar'),
    async open(page) {
      await openApp(page);
      await waitFor(page, `!!document.querySelector(${js(tid('status-version'))})`, 30000, 'the version in the status bar');
      await settle(page);
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        const bar = document.querySelector('[data-testid="statusbar"]');
        if (!bar) return ['the status bar is missing'];
        const css = getComputedStyle(bar);
        if (css.backgroundColor !== token('--surface-chrome')) out.push('the status bar is ' + css.backgroundColor + ', --surface-chrome is ' + token('--surface-chrome'));
        if (css.borderTopColor !== token('--border-subtle')) out.push('the status bar line is ' + css.borderTopColor + ', --border-subtle is ' + token('--border-subtle'));
        const { bottom, height } = bar.getBoundingClientRect();
        if (Math.abs(height - 24) > 0.5) out.push('the status bar is ' + height + 'px high, not 24px');
        if (Math.abs(bottom - innerHeight) > 0.5) out.push('the status bar does not end at the bottom of the window');
        return out;
      })()`);
    },
  },
  {
    // Plan 02 DS-6.1: the Projects panel with the seeded project and, only in the window's copy of the state, a folder of two more.
    // The project icons show the users' own colours ([data-user-color]); the masks of the status marks hold luminance, not paint.
    id: 'projects',
    root: tid('sidebar'),
    allow: ['mask'],
    async open(page) {
      await openApp(page);
      await page.evaluate(`(() => {
        const store = window.__mc.useStore;
        const extra = (id, name, color) => ({ id, name, path: 'C:/' + id, color, activeTabId: null, tabs: [], archive: [] });
        store.setState((st) => ({ s: {
          ...st.s, sidebarCollapsed: false,
          projects: [...st.s.projects.filter((p) => !p.id.startsWith('look-extra-')), extra('look-extra-1', 'Website', '#22c55e'), extra('look-extra-2', 'Mobile app', '#f59e0b')],
          projectFolders: [{ id: 'look-folder', name: 'Clients', collapsed: false, projectIds: ['look-extra-1', 'look-extra-2'] }],
        } }));
        store.getState().setUi({ sidebarView: 'projects' });
        return true;
      })()`);
      await waitFor(page, `!!document.querySelector(${js(tid('project-folder-look-folder'))}) && !!document.querySelector(${js(tid('project-item-look-extra-1'))})`, 10000, 'the project folder');
      await settle(page);
      await sleep(200); // The row colours have a short transition.
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        const sidebar = document.querySelector(${js(tid('sidebar'))});
        const css = getComputedStyle(sidebar);
        if (css.backgroundColor !== token('--surface-sidebar')) out.push('the side panel is ' + css.backgroundColor + ', not --surface-sidebar');
        if (css.borderRightColor !== token('--border-subtle') || css.borderRightWidth !== '1px') out.push('the divider is ' + css.borderRightWidth + ' ' + css.borderRightColor + ', not 1px --border-subtle');
        const row = document.querySelector(${js(tid('project-item-look'))});
        if (row?.getAttribute('aria-current') !== 'true') out.push('the active project is not current');
        else if (getComputedStyle(row).backgroundColor !== token('--accent-soft')) out.push('the active project is ' + getComputedStyle(row).backgroundColor + ', not --accent-soft');
        for (const name of sidebar.querySelectorAll('[data-testid="project-name"], [data-testid="grid-name"]')) {
          const box = name.getBoundingClientRect(), panel = sidebar.getBoundingClientRect();
          if (!box.width || box.right > panel.right) out.push('the name ' + name.textContent + ' leaves the panel');
        }
        return out;
      })()`);
    },
  },
  {
    // No database yet: the kinds as big choices in the middle of the work.
    id: 'panel-empty',
    root: tid('db-empty'),
    async open(page) {
      await openApp(page);
      await page.evaluate(`(() => {
        const store = window.__mc.useStore;
        store.setState((st) => ({ s: { ...st.s, sidebarCollapsed: false } }));
        store.getState().setUi({ sidebarView: 'db' });
        return true;
      })()`);
      await waitFor(page, `!!document.querySelector(${js(tid('db-empty'))})`, 20000, 'the kinds of a first database');
      await settle(page);
      await sleep(200); // The button colours have a short transition.
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        const empty = document.querySelector(${js(tid('db-empty'))});
        const side = document.querySelector(${js(tid('side-panel-db'))}).getBoundingClientRect(), box = empty.getBoundingClientRect();
        if (box.left < side.right - 1 || box.right > innerWidth + 1) out.push('the choices leave the work');
        if (empty.scrollWidth > empty.clientWidth + 1) out.push('the choices are cut off');
        if (empty.querySelectorAll('button').length !== 4) out.push('there are ' + empty.querySelectorAll('button').length + ' kinds, not 4');
        return out;
      })()`);
    },
  },
  {
    // Plan 02 DS-6.6: the Monitor panel with a sample of its own (the real one would show whatever runs on this computer), so a busy
    // cell, a quiet one and the app are always there.
    id: 'monitor',
    root: tid('sidebar'),
    allow: ['mask'],
    async open(page) {
      await openApp(page);
      await page.evaluate(`(() => {
        const store = window.__mc.useStore;
        const MB = 1024 * 1024;
        const row = (pid, name, cpu, mem, depth) => ({ pid, name, cpu, mem: mem * MB, depth });
        const sample = {
          ok: true, cores: 16, cpu: 41, mem: 1900 * MB, queryMs: 1,
          cells: [
            { cellId: ${js(SEED_CELLS[0])}, pid: 101, cpu: 30, mem: 700 * MB, rows: [row(101, 'cmd.exe', 0, 5, 0), row(102, 'node.exe', 30, 680, 1), row(103, 'conhost.exe', 0, 15, 0)] },
            { cellId: ${js(SEED_CELLS[1])}, pid: 201, cpu: 7, mem: 200 * MB, rows: [row(201, 'cmd.exe', 7, 200, 0)] },
            { cellId: ${js(SEED_CELLS[2])}, pid: 301, cpu: 0, mem: 6 * MB, rows: [row(301, 'cmd.exe', 0, 6, 0)] },
          ],
          app: [{ pid: 1, kind: 'main', name: 'unimux.exe', cpu: 3, mem: 260 * MB }, { pid: 2, kind: 'gpu', name: '', cpu: 1, mem: 180 * MB }],
        };
        window.mc.monitorSample = async () => sample;
        store.setState((st) => ({ s: { ...st.s, sidebarCollapsed: false } }));
        store.getState().setUi({ sidebarView: 'monitor' });
        return true;
      })()`);
      // The processes are folded until a click on their cell; `check` looks at both kinds of cards.
      for (const id of [`monitor-head-${SEED_CELLS[0]}`, 'monitor-head-app']) {
        const head = `document.querySelector(${js(tid(id))})`;
        await waitFor(page, `!!${head}`, 20000, `the row ${id}`);
        await page.evaluate(`(${head}.getAttribute('aria-expanded') !== 'true' && ${head}.click(), true)`);
      }
      await waitFor(page, `document.querySelector(${js(tid('monitor-row-102'))})?.textContent.includes('node.exe') ?? false`, 20000, 'the monitor rows');
      await settle(page);
      await sleep(200); // The row colours have a short transition.
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        ${CUT_OFF}
        const out = [];
        const panel = document.querySelector(${js(tid('monitor-panel'))});
        const tree = panel.querySelector('[role="tree"]');
        if (!tree) return ['the panel has no tree'];
        if (tree.scrollWidth > tree.clientWidth + 1) out.push('the tree scrolls sideways');
        const card = panel.querySelector(${js(tidStart('monitor-cell-'))});
        if (getComputedStyle(card).backgroundColor !== token('--surface-card')) out.push('a cell block is ' + getComputedStyle(card).backgroundColor + ', not --surface-card');
        // The numbers of every row end on the same line.
        const ends = [...card.querySelectorAll(${js(tid('monitor-mem'))})].map((m) => Math.round(m.getBoundingClientRect().right));
        if (new Set(ends).size !== 1) out.push('the memory column is not in line: ' + ends.join(', '));
        const fill = panel.querySelector(${js(`${tidStart('monitor-cell-')} [role="meter"] > span`)});
        if (getComputedStyle(fill).backgroundColor !== token('--status-danger')) out.push('the meter of the busy cell is ' + getComputedStyle(fill).backgroundColor + ', not --status-danger');
        for (const name of panel.querySelectorAll(${js(`${tid('monitor-proc')}, ${tid('monitor-label')}`)})) {
          const cpu = name.closest('[role="treeitem"]').querySelector(${js(tid('monitor-cpu'))}).getBoundingClientRect(), box = name.parentElement.getBoundingClientRect();
          // The name of a cell has its own line, the numbers stand under it: only boxes on the same line can run into each other.
          if (box.right > cpu.left && box.bottom > cpu.top + 1 && box.top < cpu.bottom - 1) out.push(name.textContent + ' runs into the numbers');
        }
        out.push(...cutOff(panel));
        return out;
      })()`);
    },
  },
  {
    // Who needs the user above the projects (1.3.0): three agents in a grid that was never opened (so no CLI starts) ask, the group shows
    // them with its count, which the tile of the rail has too. The grid is a real change of the state (the app sends its own state again
    // after a change it did not make), taken back by `close`; the waits go in last, after the tracking of waiting.ts has seen the grid (it
    // would drop marks of cells that do not wait).
    id: 'waiting',
    root: tid('sidebar'),
    allow: ['mask'],
    async open(page) {
      await openApp(page);
      await page.evaluate(`(() => {
        const store = window.__mc.useStore;
        const areas = [0, 1, 2].map((col) => ({ col, row: 0, colSpan: 1, rowSpan: 1 }));
        const asks = { id: 'look-asks', name: 'Agents', layout: { cols: 3, rows: 1, areas }, cells: ['Cleanup', 'Tests', 'Docs'].map((name, i) => ({ id: 'look-ask-' + i, name, profileId: 'look-claude' })) };
        store.getState().update((st) => ({ ...st, sidebarCollapsed: false, projects: st.projects.map((p) => (p.id === 'look' ? { ...p, tabs: [...p.tabs.filter((t) => t.id !== 'look-asks'), asks] } : p)) }));
        store.getState().setUi({ sidebarView: 'projects' });
        return true;
      })()`);
      await settle(page);
      await page.evaluate(`(() => {
        const at = (minutes) => Date.now() - minutes * 60000;
        window.__mc.useStore.getState().setUi({ waits: {
          'look-ask-0': { kind: 'permission', tool: 'Bash', since: at(130) },
          'look-ask-1': { kind: 'question', since: at(12) },
          'look-ask-2': { kind: 'input', since: at(3) },
        } });
        return true;
      })()`);
      await waitFor(page, `document.querySelectorAll(${js(tidStart('need-cell-'))}).length === 3 && !!document.querySelector(${js(tid('rail-badge'))})`, 10000, 'three rows and the count');
      await settle(page);
      await sleep(200); // The row colours have a short transition.
    },
    async close(page) {
      await onlyGrid(page);
      await waitFor(page, `!document.querySelector(${js(tidStart('need-cell-'))})`, 10000, 'the agents that asked gone');
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        ${CUT_OFF}
        const out = [];
        for (const row of document.querySelectorAll(${js(tidStart('need-cell-'))})) {
          const line = getComputedStyle(row.querySelector(${js(tid('list-row-line'))})).color;
          if (line !== token('--status-waiting')) out.push(row.dataset.testid + ' is ' + line + ', not --status-waiting');
          if (row.scrollWidth > row.clientWidth + 1) out.push(row.dataset.testid + ' is wider than the panel');
        }
        const badge = document.querySelector(${js(tid('rail-badge'))});
        if (badge.textContent !== '3') out.push('the rail badge says ' + badge.textContent + ', not 3');
        const b = badge.getBoundingClientRect(), tile = badge.closest(${js(tidStart('rail-tile-'))}).getBoundingClientRect();
        if (b.right > tile.right + 0.5 || b.top < tile.top - 0.5) out.push('the rail badge leaves its tile');
        out.push(...cutOff(document.querySelector(${js(tid('needs-group'))})));
        return out;
      })()`);
    },
  },
  {
    // The tab "Zadania" of the right panel. Two agents with a role in a second grid (never opened, so no CLI starts) and their tasks, saved
    // with the state. The page clock runs a few minutes ahead, so the agent of the queued task counts as one that gets no tasks and
    // its line shows (a task of a closed agent does not stay open: the app cancels it).
    id: 'team',
    root: tid('team-panel'),
    allow: ['mask'],
    async open(page) {
      await openApp(page);
      await page.evaluate(`(() => {
        const store = window.__mc.useStore;
        window.__lookNow ??= Date.now;
        Date.now = () => window.__lookNow.call(Date) + 5 * 60000;
        const ago = (minutes) => Date.now() - minutes * 60000;
        const cell = (id, name, role) => ({ id, name, profileId: 'look-claude', role });
        const team = { id: 'look-team', name: 'Team', layout: { cols: 2, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }, { col: 1, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [cell('look-lead', 'Lead', 'coordinator'), cell('look-api', 'API', 'worker')] };
        const task = (id, title, status, extra = {}) => ({ id, projectId: 'look', cellId: 'look-api', fromCellId: 'look-lead', title, prompt: 'Read the plan and do this part of it.', status, delivery: 'native', createdAt: ago(20), updatedAt: ago(10), ...extra });
        const message = (id, toCellId, fromCellId, text, extra = {}) => ({ id, projectId: 'look', toCellId, fromCellId, text, delivery: 'native', createdAt: ago(8), ...extra });
        store.getState().update((st) => ({
          ...st,
          projects: st.projects.map((p) => (p.id === 'look' ? { ...p, tabs: [...p.tabs.filter((t) => t.id !== 'look-team'), team] } : p)),
          automation: {
            paused: false,
            tasks: [
              task('look-t1', 'Orders endpoint with paging', 'in_progress'),
              task('look-t2', 'Validate the query parameters', 'blocked', { blockedReason: 'The schema of the filter is not decided yet.' }),
              task('look-t3', 'Tests for the orders endpoint', 'queued', { dependsOn: ['look-t1'] }),
              task('look-t4', 'Read the old client', 'completed', { result: { summary: 'The client never sent the page size.', files: ['src/client.ts'], tests: ['npm test: 12 passed'], branch: 'orders', commit: 'abc1234' } }),
              task('look-t5', 'Port the reports page', 'cancelled'),
            ],
            messages: [message('look-m1', 'look-api', 'look-lead', 'Start with the paging.', { readAt: ago(7) }), message('look-m2', 'look-lead', 'look-api', 'The filter needs a decision.')],
            events: [
              { id: 'look-e1', projectId: 'look', cellId: 'look-lead', action: 'task_created', detail: 'Orders endpoint with paging', createdAt: ago(20) },
              { id: 'look-e2', projectId: 'look', cellId: 'look-api', action: 'task_blocked', detail: 'Validate the query parameters', createdAt: ago(10) },
            ],
          },
        }));
        return true;
      })()`);
      await waitFor(page, TEAM_SHOWN, 20000, 'the tab of the tasks');
      await waitFor(page, `!!document.querySelector(${js(tid('team-task-look-t2'))}) && !!document.querySelector(${js(tid('team-stuck'))})`, 20000, 'the tasks and the agent that gets none');
      await settle(page);
      await sleep(200); // The row and button colours have a short transition.
    },
    async close(page) {
      await page.evaluate(`(Date.now = window.__lookNow, delete window.__lookNow, true)`);
      await closeDetail(page);
      await onlyGrid(page);
    },
    async check(page) {
      const out = await page.evaluate(`(async () => {
        ${TOKEN_PROBE}
        ${CUT_OFF}
        const out = [];
        const panel = document.querySelector(${js(tid('team-panel'))});
        const frames = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        // The tab itself is see-through: the ground is that of the right panel around it, or of whatever comes between them.
        let ground = panel;
        while (ground.parentElement && getComputedStyle(ground).backgroundColor === 'rgba(0, 0, 0, 0)') ground = ground.parentElement;
        if (!ground.closest(${js(tid('right-panel-place'))})) out.push('the panel has no ground of its own');
        if (getComputedStyle(ground).backgroundColor !== token('--surface-sidebar')) out.push('the panel is ' + getComputedStyle(ground).backgroundColor + ', not --surface-sidebar');
        const q = (id) => [...document.querySelectorAll('[data-testid]')].find((el) => el.dataset.testid === id);
        const press = async (id) => { const el = q(id); if (!el) { out.push(id + ' is missing'); return; } el.click(); await frames(); await frames(); };
        const list = async () => { while (q('team-back')) await press('team-back'); };
        // Every page: nothing leaves the panel, and no text loses the lower part of its letters.
        const look = (name) => {
          for (const box of [panel, ...panel.querySelectorAll('*')]) {
            if (getComputedStyle(box).overflowY === 'auto' && box.scrollWidth > box.clientWidth + 1) out.push(name + ' is wider than its box: ' + box.className);
          }
          out.push(...cutOff(panel).map((line) => name + ': ' + line));
        };
        await list();
        look('the list');
        await press('team-task-look-t2');
        look('a task');
        await list();
        for (const row of ['team-open-agents', 'team-open-activity']) { await press('right-panel-more'); await press(row); look(row); await list(); }
        await press('team-new-task');
        look('a new task');
        await list();
        // The page of an agent in a low window: the field to write in stays in view when it opens, when a message comes and while it grows.
        await press('team-thread-look-api');
        look('an agent');
        const before = panel.style.cssText;
        panel.style.cssText += ';flex:none;height:300px';
        const inView = (when) => {
          const field = q('team-reply').getBoundingClientRect(), box = panel.getBoundingClientRect();
          if (field.top < box.top - 1 || field.bottom > box.bottom + 1) out.push('low panel, ' + when + ': the field to write in is out of view');
        };
        await frames();
        inView('the page opens');
        const store = window.__mc.useStore;
        store.getState().update((st) => ({ ...st, automation: { ...st.automation, messages: [...st.automation.messages, { ...st.automation.messages[0], id: 'look-m3', text: 'One more.' }] } }));
        await frames();
        inView('a message came');
        const write = (text) => { const field = q('team-reply-text'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); };
        write('One line\\n'.repeat(5));
        await frames();
        inView('a long text');
        write('');
        store.getState().update((st) => ({ ...st, automation: { ...st.automation, messages: st.automation.messages.filter((m) => m.id !== 'look-m3') } }));
        panel.style.cssText = before;
        await list();
        const stuck = panel.querySelector(${js(`${tid('team-stuck')} .ui-problem__icon`)});
        if (!stuck || getComputedStyle(stuck).color !== token('--status-danger')) out.push('the mark of the agent that never started is not --status-danger');
        return out;
      })()`);
      await settle(page);
      return out;
    },
  },
  {
    // Plan 02 CL-2.5: the command palette, a dialog 12 vh from the top; the search field keeps the focus.
    id: 'palette',
    root: tid('dialog-palette'),
    async open(page) {
      await openApp(page);
      await page.evaluate(`(window.__mc.useStore.getState().setUi({ palette: true }), true)`);
      await waitFor(page, `document.querySelectorAll(${js(tid('palette-item'))}).length > 0`, 10000, 'the palette rows');
      await settle(page);
      await sleep(200); // The selected row's fill has a short transition.
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        ${TOP_DIALOG_CHECK}
        const out = [];
        checkTopDialog('the palette', ${js(tid('dialog-palette'))}, out);
        if (document.activeElement?.dataset.testid !== 'palette-input') out.push('the search field does not have the focus');
        return out;
      })()`);
    },
  },
  {
    // Plan 02 CL-2.5: the recently used tabs while Ctrl+Tab is held (the key press is dispatched, its keyup never comes); the
    // SFTP tab gives the strip a second tab.
    id: 'tab-switcher',
    root: tid('dialog-tab-switcher'),
    async open(page) {
      await openApp(page);
      await page.evaluate(`(window.__mc.useSftpStore.setState({ isOpen: true, isFront: false }), true)`);
      await settle(page);
      await page.evaluate(`(document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })), true)`);
      await waitFor(page, `!!document.querySelector(${js(tid('dialog-tab-switcher'))})`, 10000, 'the tab switcher');
      await settle(page);
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        ${TOP_DIALOG_CHECK}
        const out = [];
        checkTopDialog('the tab switcher', ${js(tid('dialog-tab-switcher'))}, out);
        return out;
      })()`);
    },
    async close(page) { await page.evaluate(`(window.__mc.useSftpStore.setState({ isOpen: false }), true)`); },
  },
  {
    // Plan 02 CL-2.6: a question with a text answer (a tab name, a file name).
    id: 'dialog-prompt',
    root: tid('dialog-prompt'),
    async open(page) {
      await openDialog(page, `{ dialog: { id: 9001, kind: 'prompt', title: 'Grid name', value: 'Grid', placeholder: 'Name', onSubmit() {} } }`, 'dialog-prompt');
    },
    check: (page) => checkDialog(page, 'dialog-prompt', 'dialog-prompt-input'),
  },
  {
    // Plan 02 CL-2.6: a removal with every part of a confirm: the address, the text, the check and the left action. It opens on
    // Cancel.
    id: 'dialog-confirm',
    root: tid('dialog-confirm'),
    async open(page) {
      await openDialog(page, `{ dialog: { id: 9002, kind: 'confirm', title: 'Remove the worktree?', body: 'Uncommitted files: 1', url: 'https://example.com/path', check: 'Do not ask again',
        actions: [{ label: 'Copy', value: 'copy', side: 'left' }, { label: 'Keep', value: 'keep' }, { label: 'Remove', value: 'remove', danger: true }], onChoose() {} } }`, 'dialog-confirm');
    },
    check: (page) => checkDialog(page, 'dialog-confirm', 'confirm-cancel'),
  },
  {
    // Plan 02 CL-2.6: the project editor. The project icons and the swatches show the user's own colours.
    id: 'dialog-project',
    root: tid('dialog-project'),
    allow: ['.picon', '.modals-colors'],
    async open(page) {
      await openDialog(page, `{ modal: { kind: 'project', projectId: 'look' } }`, 'dialog-project');
    },
    check: (page) => checkDialog(page, 'dialog-project', 'project-name'),
  },
  {
    // Plan 02 CL-2.6: the history on its closed grids (the scratch home has no conversations).
    id: 'dialog-history',
    root: tid('dialog-history'),
    async open(page) {
      await openDialog(page, `{ modal: { kind: 'history', projectId: 'look' } }`, 'dialog-history');
      await page.evaluate(`(document.querySelectorAll(${js(`${tid('dialog-history')} [role="tab"]`)})[1].click(), true)`);
      await waitFor(page, `!!document.querySelector(${js(`${tid('dialog-history')} [role="listitem"]`)})`, 10000, 'the closed grid');
      await settle(page);
      await sleep(200); // The chosen tab's colour has a short transition.
    },
    check: (page) => checkDialog(page, 'dialog-history', ''),
  },
  {
    // The window of a new grid on its first count, with both folds open.
    id: 'dialog-grid',
    root: tid('dialog-grid'),
    async open(page) {
      await openDialog(page, `{ modal: { kind: 'grid', projectId: 'look' } }`, 'dialog-grid');
      for (const fold of ['dialog-grid-names', 'dialog-grid-own']) await page.evaluate(`(document.querySelector(${js(tid(fold))}).click(), true)`);
      await settle(page);
    },
    async check(page) {
      const out = await checkDialog(page, 'dialog-grid', '');
      return [...out, ...await page.evaluate(`(() => {
        const out = [];
        const dialog = document.querySelector(${js(tid('dialog-grid'))});
        const focus = document.activeElement;
        if (focus?.getAttribute('role') !== 'radio' || focus.textContent !== '4') out.push('the focus is not on the chosen size');
        for (const part of dialog.querySelectorAll('[role="radiogroup"], ' + ${js(tid('dialog-grid-preview'))})) if (part.scrollWidth > part.clientWidth + 1) out.push((part.dataset.testid || part.getAttribute('aria-label')) + ' is cut off');
        return out;
      })()`), ...await checkInstallOver(page, 'dialog-grid')];
    },
  },
  {
    // Plan 02 CL-2.7: one prompt to many agents. The last seeded cell takes the stand-in Claude profile (lookEnv): the one agent.
    id: 'dialog-agent-prompt',
    root: tid('dialog-agent-prompt'),
    async open(page) {
      await openApp(page);
      await page.evaluate(`(window.__mc.actions.changeCellProfile(${js(SEED_CELLS[3])}, 'look-claude'), true)`);
      await openDialog(page, `{ modal: { kind: 'agentPrompt', tabId: 'look-grid' } }`, 'dialog-agent-prompt');
      await waitFor(page, `!!document.querySelector(${js(tidStart('agent-prompt-row-'))})`, 10000, 'the agent row');
      await settle(page);
    },
    check: (page) => checkDialog(page, 'dialog-agent-prompt', 'agent-prompt-text'),
  },
  {
    // Plan 02 CL-2.7: the export of a conversation (seedConversation) with its preview.
    id: 'dialog-conv-export',
    root: tid('dialog-conv-export'),
    async open(page, ctx) {
      seedConversation(ctx);
      await openDialog(page, `{ modal: { kind: 'convExport', source: { cli: 'claude', id: ${js(LOOK_SESSION)} } } }`, 'dialog-conv-export');
      await waitFor(page, `!!document.querySelector(${js(tid('conv-export-preview'))})`, 20000, 'the export preview');
      await settle(page);
    },
    check: (page) => checkDialog(page, 'dialog-conv-export', ''),
  },
  {
    // Plan 02 CL-2.7: find in the first seeded terminal (Ctrl+Shift+F from its keyboard, dispatched), with one toggle on. The bar
    // stays inside its cell, and Esc gives the keyboard back to the terminal; the check opens it again for the screenshot.
    id: 'find-bar',
    root: tid('find-widget'),
    async open(page) {
      await openApp(page);
      await openFindBar(page);
      await page.evaluate(`(document.querySelector(${js(`${tid('find-widget')} [data-find="caseSensitive"]`)}).click(), true)`);
      await settle(page);
      await sleep(200); // The toggle's fill has a short transition.
    },
    async check(page) {
      const out = await page.evaluate(`(async () => {
        const out = [];
        const bar = document.querySelector(${js(tid('find-widget'))});
        const card = document.querySelector('[data-cell-id="' + ${js(SEED_CELLS[0])} + '"]');
        const input = bar.querySelector('input');
        if (document.activeElement !== input) out.push('the find field does not have the focus');
        const b = bar.getBoundingClientRect(), c = card.getBoundingClientRect();
        if (b.left < c.left || b.right > c.right || b.top < c.top) out.push('the find bar leaves its cell');
        // Narrow cells (a grid of 4 or 5 columns, down to MIN_CELL_WIDTH): the text stays readable and nothing leaves the bar.
        const host = bar.parentElement;
        for (const width of [366, 325, 240, 160]) {
          host.style.right = 'auto';
          host.style.width = width + 'px';
          const box = bar.getBoundingClientRect(), field = input.parentElement.getBoundingClientRect();
          const count = bar.querySelector('[data-testid="find-count"]'), said = count.textContent;
          for (const text of ['', '128 / 1024']) {
            count.textContent = text;
            if (input.clientWidth < 50) out.push('the find field shows ' + input.clientWidth + 'px of text beside "' + text + '" in a cell of ' + width + 'px');
          }
          count.textContent = said;
          if (box.left < host.getBoundingClientRect().left) out.push('the find bar leaves a cell of ' + width + 'px');
          for (const button of bar.querySelectorAll('button')) {
            const r = button.getBoundingClientRect(), within = input.parentElement.contains(button) ? field : box;
            if (r.width && (r.left < within.left || r.right > within.right)) out.push(button.dataset.find + ' overflows in a cell of ' + width + 'px');
          }
        }
        host.style.right = host.style.width = '';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        if (document.querySelector(${js(tid('find-widget'))})) out.push('Esc does not close the find bar');
        if (!card.contains(document.activeElement)) out.push('Esc does not give the focus back to the terminal');
        return out;
      })()`);
      await openFindBar(page);
      await settle(page);
      return out;
    },
  },
  {
    // Plan 02 DS-6.2: the Files panel on the sidebar surface with an open folder. The project icon shows the user's own colour.
    id: 'files',
    root: tid('files-view'),
    allow: ['.picon', ...FILE_MARKS],
    async open(page, ctx) {
      seedFiles(ctx);
      await openApp(page);
      const tile = tid('rail-tile-files');
      if (!await page.evaluate(`document.querySelector(${js(tile)})?.getAttribute('aria-selected') === 'true' && !window.__mc.useStore.getState().s.sidebarCollapsed`)) {
        await page.evaluate(`(document.querySelector(${js(tile)}).click(), true)`);
      }
      const folder = tid('explorer-row-look-files');
      await waitFor(page, `!!document.querySelector(${js(folder)})`, 20000, 'the folder in the Files panel');
      if (!await page.evaluate(`document.querySelector(${js(folder)}).getAttribute('aria-expanded') === 'true'`)) await page.evaluate(`(document.querySelector(${js(folder)}).click(), true)`);
      await waitFor(page, `!!document.querySelector(${js(tid('explorer-row-look-files/catalog.ts'))})`, 20000, 'the files of the folder');
      await settle(page);
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        const row = document.querySelector(${js(tid('explorer-row-look-files'))});
        const fill = getComputedStyle(row).backgroundColor;
        if (fill !== token('--accent-soft')) out.push('the selected folder is ' + fill + ', not --accent-soft');
        for (const name of document.querySelectorAll(${js(`${tid('files-view')} ${tid('explorer-name')}`)})) {
          const height = name.getBoundingClientRect().height, text = parseFloat(getComputedStyle(name).fontSize);
          if (height < text * 1.3) out.push(name.textContent + ' is cut off at ' + height + 'px');
        }
        return out;
      })()`);
    },
  },
  {
    // Plan 02 DS-6.2: a code file in its tab: toolbar and editor on the card surface, the highlighting in the syntax colours.
    id: 'file-editor',
    root: tid('file-editor'),
    allow: FILE_MARKS,
    async open(page, ctx) {
      await openLookFile(page, ctx, 'catalog.ts', '.cm-line span');
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        const tab = document.querySelector(${js(tid('file-editor'))});
        const editor = tab.querySelector('.cm-editor');
        if (getComputedStyle(editor).backgroundColor !== token('--surface-card')) out.push('the editor is ' + getComputedStyle(editor).backgroundColor + ', not --surface-card');
        const colours = new Set([...tab.querySelectorAll('.cm-line span')].map((el) => getComputedStyle(el).color));
        for (const name of ['--syntax-keyword', '--syntax-string', '--syntax-literal', '--syntax-comment', '--syntax-type']) if (!colours.has(token(name))) out.push('no text in ' + name);
        const bar = tab.querySelector(${js(tid('file-editor-toolbar'))});
        // The path and the controls have no box of their own (display: contents): what they hold stands in the row.
        const boxes = (el) => { const { display } = getComputedStyle(el); return display === 'none' ? [] : display === 'contents' ? [...el.children].flatMap(boxes) : [el]; };
        const parts = [...bar.firstElementChild.children].flatMap(boxes);
        const middles = parts.map((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
        if (!parts.some((el) => el.textContent === 'catalog.ts')) out.push('no name of the file in the toolbar');
        if (Math.max(...middles) - Math.min(...middles) >= 1) out.push('the toolbar is not in one line: ' + parts.map((el, i) => (el.textContent || el.className) + ' ' + middles[i]).join(', '));
        return out;
      })()`);
    },
  },
  {
    // Plan 02 DS-6.2: a file in the preview dialog.
    id: 'file-preview',
    root: tid('dialog-file-preview'),
    allow: FILE_MARKS,
    async open(page, ctx) {
      seedFiles(ctx);
      await openDialog(page, `{ modal: { kind: 'file', projectId: 'look', relativePath: 'look-files/catalog.ts' } }`, 'dialog-file-preview');
      await waitFor(page, `!!document.querySelector(${js(tid('file-preview'))})`, 20000, 'the text of the file');
      await settle(page);
    },
    check: (page) => checkDialog(page, 'dialog-file-preview', ''),
  },
  {
    // Plan 02 DS-6.2: a Markdown file, which opens as its rendered preview.
    id: 'markdown',
    root: tid('file-editor'),
    allow: FILE_MARKS,
    async open(page, ctx) {
      await openLookFile(page, ctx, 'guide.md', `${tid('markdown-preview')} table`);
    },
    async check(page) {
      return page.evaluate(`(() => {
        const out = [];
        const article = document.querySelector(${js(tid('markdown-preview'))});
        const size = (selector) => parseFloat(getComputedStyle(article.querySelector(selector)).fontSize);
        const sizes = ['h1', 'h2', 'h3', 'p'].map(size);
        if (!sizes.every((v, i) => i === 0 || v < sizes[i - 1])) out.push('the text levels are ' + sizes.join(', ') + 'px');
        if (size('p code') >= size('p')) out.push('inline code is ' + size('p code') + 'px in text of ' + size('p') + 'px');
        const chosen = document.querySelector(${js(`${tid('markdown-view-toggle')} [aria-checked="true"]`)});
        if (chosen?.textContent !== 'Preview') out.push('the chosen view is ' + chosen?.textContent);
        return out;
      })()`);
    },
  },
  {
    // Plan 02 DS-6.2: find and replace across the project, with matches, a replacement and one toggle on.
    id: 'find-replace',
    root: tid('dialog-find-replace'),
    async open(page, ctx) {
      seedFiles(ctx);
      await openDialog(page, `{ modal: { kind: 'search', projectId: 'look' } }`, 'dialog-find-replace');
      const type = (selector, text) => page.evaluate(`(() => {
        const input = document.querySelector(${js(selector)});
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${js(text)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await type(tid('find-query'), 'LIMIT');
      await type(tid('find-replacement'), 'MAX');
      const toggle = tid('find-toggle-case');
      if (!await page.evaluate(`document.querySelector(${js(toggle)}).getAttribute('aria-pressed') === 'true'`)) await page.evaluate(`(document.querySelector(${js(toggle)}).click(), true)`);
      await waitFor(page, `document.querySelectorAll(${js(tid('find-match'))}).length >= 3 && !document.querySelector(${js(tid('find-rerun'))}).disabled`, 20000, 'the matches');
      await settle(page);
      await sleep(200); // The toggle's fill has a short transition.
    },
    check: (page) => checkDialog(page, 'dialog-find-replace', 'find-query'),
  },
  {
    // Plan 02 DS-6.3: the Git panel with one change and three commits. The graph lanes are chart colours; the rows are as high as
    // the graph draws them (GRAPH_ROW) and no text is cut off.
    id: 'git',
    root: tid('git-panel'),
    allow: FILE_MARKS,
    async open(page, ctx) {
      await openGit(page, ctx);
    },
    async check(page) {
      return page.evaluate(`(() => {
        const out = [];
        const panel = document.querySelector(${js(tid('git-panel'))});
        for (const row of panel.querySelectorAll(${js(tidStart('git-commit-'))})) {
          const graph = row.querySelector('svg').getBoundingClientRect().height, height = row.getBoundingClientRect().height;
          if (Math.abs(graph - height) > 0.5) out.push('a commit row is ' + height + 'px high, its graph ' + graph + 'px');
        }
        const main = panel.querySelector(${js(tid('git-submit'))}).getBoundingClientRect(), box = panel.querySelector(${js(tid('git-message'))}).getBoundingClientRect();
        if (Math.abs(main.left - box.left) > 1 || Math.abs(main.right - box.right) > 1) out.push('the Commit button is not as wide as the message box');
        for (const el of panel.querySelectorAll('[class~="ui-button__label"], [class~="ui-chip__label"], [class~="git-file-name"], [class~="git-subject-text"]')) {
          const height = el.getBoundingClientRect().height, text = parseFloat(getComputedStyle(el).fontSize);
          if (height && height < text * 1.3) out.push(el.textContent + ' is cut off at ' + height + 'px');
        }
        if (panel.scrollWidth > panel.clientWidth + 1) out.push('the panel is wider than its column');
        return out;
      })()`);
    },
  },
  {
    // Plan 02 DS-6.3: the diff of the change in its tab: added and removed lines on the soft status fills.
    id: 'git-diff',
    root: tid('git-diff-view'),
    allow: FILE_MARKS,
    async open(page, ctx) {
      await openGit(page, ctx);
      await page.evaluate(`(document.querySelector(${js(tid('git-change-README.md'))}).click(), true)`);
      await waitFor(page, `!!document.querySelector(${js(`${tid('git-diff-view')} ${tid('git-diff-line')}[data-kind="add"]`)})`, 20000, 'the diff');
      await settle(page);
    },
    async check(page) {
      return page.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        for (const [kind, status] of [['add', '--status-ok'], ['del', '--status-danger']]) {
          const line = document.querySelector('[data-testid="git-diff-view"] [data-testid="git-diff-line"][data-kind="' + kind + '"]');
          if (!line) { out.push('no ' + kind + ' line'); continue; }
          const fill = getComputedStyle(line).backgroundColor, mark = getComputedStyle(line.querySelector('[data-testid="git-diff-sign"]')).color;
          if (fill !== token(status + '-soft')) out.push('a line of ' + kind + ' is ' + fill + ', not ' + status + '-soft');
          if (mark !== token(status)) out.push('the mark of ' + kind + ' is ' + mark + ', not ' + status);
        }
        return out;
      })()`);
    },
  },
  {
    // Plan 02 DS-6.3: the details of the last commit in the History section.
    id: 'git-history',
    root: tid('git-details'),
    allow: FILE_MARKS,
    async open(page, ctx) {
      await openGit(page, ctx);
      await page.evaluate(`(document.querySelector(${js(tidStart('git-commit-'))}).click(), true)`);
      await waitFor(page, `!!document.querySelector(${js(`${tid('git-details')} ${tid('git-details-file')}`)})`, 20000, 'the files of the commit');
      await settle(page);
    },
  },
  {
    // Plan 02 DS-6.3: "Publish to GitHub" (the scratch repository has no remote). Nothing is published.
    id: 'dialog-git-publish',
    root: tid('dialog-git-publish'),
    async open(page, ctx) {
      await openGitDialog(page, ctx, 'git-menu-publish', 'dialog-git-publish');
    },
    check: (page) => checkDialog(page, 'dialog-git-publish', 'gh-publish-name'),
  },
  {
    // Plan 02 DS-6.3: "Clone a repository" into a new folder. Nothing is cloned.
    id: 'dialog-git-clone',
    root: tid('dialog-git-clone'),
    async open(page, ctx) {
      await openGitDialog(page, ctx, 'git-menu-clone', 'dialog-git-clone');
    },
    check: (page) => checkDialog(page, 'dialog-git-clone', 'git-clone-url'),
  },
  {
    // Plan 02 DS-6.4: the database panel with the unfolded Postgres connection. A folder or connection colour is the user's.
    id: 'db',
    root: tid('db-panel'),
    async open(page, ctx) {
      await openDbPanel(page, ctx, 'look pg', 'products');
    },
  },
  {
    // Plan 02 DS-6.4: a table's data with one staged edit, one new row and the selected cell.
    id: 'db-table',
    root: DB_TAB,
    async open(page, ctx) {
      await openDbPanel(page, ctx, 'look pg', 'products');
      await page.evaluate(`(${dbRow('products')}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true)`);
      const cell = `document.querySelector(${js(`${DB_TAB} ${tid('db-grid')} [aria-rowindex="3"] ${tid('db-gcell')}[data-col="1"]`)})`;
      await waitFor(page, `!!${cell}`, 30000, 'the rows of products');
      if (await page.evaluate(`${cell}.dataset.state !== 'changed'`)) {
        await page.evaluate(`(${cell}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), true)`);
        const editor = `document.querySelector(${js(`${tid('db-cell-editor')} input`)})`;
        await waitFor(page, `!!${editor}`, 10000, 'the cell editor');
        await page.evaluate(`(() => {
          const input = ${editor};
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Corner shelf');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`);
        await settle(page);
        await page.evaluate(`(${editor}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })), true)`);
        await waitFor(page, `${cell}?.dataset.state === 'changed'`, 10000, 'the staged cell');
        await page.evaluate(`(document.querySelector(${js(`${DB_TAB} [data-action=add-row]`)}).click(), true)`);
      }
      await waitFor(page, `!!document.querySelector(${js(`${DB_TAB} ${tidStart('db-row-')}[data-state=inserted]`)})`, 10000, 'the new row');
      await settle(page);
    },
  },
  {
    // The form of a saved connection: a detail on the right.
    id: 'dialog-db-connection',
    root: tid('dialog-db-connection'),
    async open(page, ctx) {
      await openApp(page);
      const ids = await lookDatabases(page, ctx);
      if (!(await page.evaluate(`!!document.querySelector(${js(tid('db-panel'))})`))) await page.evaluate(`(document.querySelector(${js(tid('rail-tile-db'))}).click(), true)`);
      await waitFor(page, `!!document.querySelector(${js(tid(`db-edit-${ids.pg}`))})`, 20000, 'the pencil of the connection');
      await page.evaluate(`(document.querySelector(${js(tid(`db-edit-${ids.pg}`))}).click(), true)`);
      await waitFor(page, `!!document.querySelector(${js(tid('dialog-db-connection'))})`, 20000, 'the form of the connection');
      await settle(page);
    },
    check: (page) => page.evaluate(`(() => {
      const form = document.querySelector(${js(tid('dialog-db-connection'))});
      const out = [];
      if (!form.closest(${js(tid('right-panel-place'))})) out.push('the form is not in the right panel');
      if (form.scrollWidth > form.clientWidth + 1) out.push('the form is cut off');
      return out;
    })()`),
  },
  {
    // Plan 02 DS-6.4: the "New key" dialog of the key browser (every Redis dialog is the same frame, redis/common.tsx).
    id: 'dialog-redis',
    root: tid('redis-dialog'),
    async open(page, ctx) {
      await openRedisKeys(page, ctx);
      await page.evaluate(`(document.querySelector(${js(tid('redis-new-key'))}).click(), true)`);
      await waitFor(page, `!!document.querySelector(${js(tid('redis-new-name'))})`, 10000, 'the new key dialog');
      await settle(page);
      await sleep(200);
    },
    check: (page) => checkDialog(page, 'redis-dialog', 'redis-new-name'),
  },
  {
    // Plan 02 DS-6.4: the key browser with a hash in the value panel. After `dialog-redis`: it closes that dialog.
    id: 'redis',
    root: tid('redis-browser'),
    async open(page, ctx) {
      await openRedisKeys(page, ctx);
      const key = `[...document.querySelectorAll(${js(tidStart('redis-key-'))})].find((e) => e.dataset.key === 'user:1')`;
      if (!(await page.evaluate(`!!${key}`))) {
        await page.evaluate(`([...document.querySelectorAll(${js(tidStart('redis-folder-'))})].find((e) => e.textContent.startsWith('user')).click(), true)`);
      }
      await waitFor(page, `!!${key}`, 10000, 'the key user:1');
      await page.evaluate(`(${key}.click(), true)`);
      await waitFor(page, `!!document.querySelector(${js(tid('right-panel-title'))})`, 10000, 'the value of user:1');
      await settle(page);
    },
  },
  {
    // Plan 02 DS-6.5: the saved hosts with their groups. A host colour is the user's.
    id: 'ssh',
    root: tid('ssh-panel'),
    async open(page, ctx) {
      await openHosts(page, ctx);
      await waitFor(page, `document.querySelectorAll(${js(tidStart('ssh-tile-'))}).length === 2`, 10000, 'the two hosts');
      await settle(page);
    },
  },
  {
    // Plan 02 DS-6.5: the details of a host on the right. The colour swatch shows the user's colour, the preview of a terminal theme the
    // colours of that theme.
    id: 'ssh-host-editor',
    root: tid('ssh-detail'),
    allow: ['.color-swatch', '.ssh-theme-preview'],
    async open(page, ctx) {
      await openHosts(page, ctx);
      const tile = `document.querySelector(${js(tid(`ssh-tile-${SSH_HOSTS.web}`))})`;
      await waitFor(page, `!!${tile}`, 10000, 'the row of web-1');
      await page.evaluate(`(${tile}.querySelector(${js(tid('ssh-host-edit'))}).click(), true)`);
      await waitFor(page, `document.querySelector(${js(`${tid('ssh-detail')} [data-field=label]`)})?.value === 'web-1'`, 10000, 'the host editor');
      await settle(page);
    },
  },
  {
    // Plan 02 DS-6.5: both file panes on the test server. The file marks keep their type colours (FileIcon.tsx).
    id: 'sftp',
    root: tid('sftp-view'),
    allow: ['.file-type-icon', '.explorer-folder-icon'],
    open: openSftp,
  },
  {
    // Plan 02 DS-6.5: the permissions of a remote folder with the recursive part open.
    id: 'dialog-sftp-permissions',
    root: tid('dialog-sftp-permissions'),
    async open(page, ctx) {
      await openSftp(page, ctx);
      const dialog = tid('dialog-sftp-permissions');
      if (!(await page.evaluate(`!!document.querySelector(${js(dialog)})`))) {
        const row = `document.querySelector(${js(tid('sftp-row-remote-site'))})`;
        await page.evaluate(`(() => {
          const b = ${row}.getBoundingClientRect();
          ${row}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 8 }));
          return true;
        })()`);
        const item = `[...document.querySelectorAll(${js(`${tid('context-menu')} ${tid('context-menu-item')}`)})].find((e) => e.textContent.startsWith('Permissions'))`;
        await waitFor(page, `!!${item}`, 10000, 'the Permissions item');
        await page.evaluate(`(${item}.click(), true)`);
      }
      await waitFor(page, `!!document.querySelector(${js(`${dialog} [data-field=recursive]`)})`, 10000, 'the permissions dialog');
      await settle(page);
      await sleep(200);
    },
    check: (page) => checkDialog(page, 'dialog-sftp-permissions', ''),
    // After the picture: the next surface expects no open dialog.
    async close(page) {
      await page.evaluate(`(document.querySelector(${js(tid('dialog-sftp-permissions-cancel'))}).click(), true)`);
      await waitFor(page, `!document.querySelector(${js(tid('dialog-sftp-permissions'))})`, 10000, 'the permissions dialog closed');
    },
  },
  {
    // Plan 02 DS-6.5: the connecting card of an SSH cell with its host key question, in a grid of its own (closed again after).
    id: 'ssh-connect',
    root: tid('ssh-card'),
    async open(page, ctx) {
      await openApp(page);
      await lookSshHosts(page, ctx);
      const question = `!!document.querySelector(${js(`${tid('ssh-card')} ${tid('ssh-hostkey-save')}`)})`;
      if (!(await page.evaluate(question))) {
        await page.evaluate(`(void window.__mc.actions.openTab('look', { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, [{ profileId: 'shell', worktree: false, sshHostId: ${js(SSH_HOSTS.db)} }], 'db-1'), true)`);
      }
      await waitFor(page, question, 30000, 'the host key question in the card');
      await settle(page);
    },
    async close(page) { await onlyGrid(page); },
  },
  // Plan 02 DS-6.7: the Settings page, one surface per section.
  ...SETTINGS_SECTIONS.map((section) => ({
    id: `settings-${section}`,
    root: tid('settings-page'),
    // The previews of the terminal themes of SSH hosts show the colours of those themes.
    ...(section === 'terminal' ? { allow: ['.ssh-theme-preview'] } : {}),
    open: (page) => openSettings(page, section),
    check: (page) => checkSettings(page, section),
  })),
  {
    // Plan 02 DS-6.8: the sign-in window of Claude Code while the sign-in runs (the silent stand-in of lookEnv): the
    // waiting state; its terminal opens by itself after a while, because no page to sign in on shows up.
    id: 'dialog-auth',
    root: tid('dialog-auth'),
    allow: [`${tid('auth-terminal')} .xterm`],
    async open(page) {
      await openDialog(page, `{ modal: { kind: 'auth', provider: 'claude', target: { type: 'new' } } }`, 'dialog-auth');
      await waitFor(page, `!!document.querySelector(${js(tid('command-details'))})`, 20000, 'the running sign-in');
      await settle(page);
    },
    async check(page) {
      const out = await checkDialog(page, 'dialog-auth', '');
      return out.concat(await page.evaluate(`(() => {
        const dialog = document.querySelector(${js(tid('dialog-auth'))});
        const body = document.querySelector(${js(tid('dialog-auth-body'))});
        const out = [];
        if (!dialog.contains(document.activeElement)) out.push('the sign-in window does not have the focus');
        if (dialog.querySelector(${js(tid('dialog-auth-status'))}).dataset.state !== 'wait') out.push('the sign-in is not waiting');
        if (body.scrollHeight > body.clientHeight + 1) out.push('the sign-in window scrolls');
        return out;
      })()`));
    },
  },
  {
    // Plan 02 DS-6.8: the install window on its list of methods. Nothing is installed.
    id: 'dialog-install',
    root: tid('dialog-install'),
    async open(page) {
      await openDialog(page, `{ install: { cli: 'claude', locked: false } }`, 'dialog-install');
      await waitFor(page, `!document.querySelector(${js(`${tid('dialog-install')} .ui-spinner`)})`, 20000, 'the install methods');
      await settle(page);
    },
    check: (page) => checkDialog(page, 'dialog-install', 'dialog-install'),
  },
  {
    // Plan 02 DS-6.8: the question of an agent (unimux tools for agents), above every dialog; Deny has the focus.
    id: 'dialog-mcp-app',
    root: tid('dialog-mcp-app'),
    async open(page) {
      await openApp(page);
      await page.evaluate(`(window.__mc.mcpDialogs.receiveDialog('confirm', { id: 'look-question', cell: ${js(SEED_CELLS[0])}, cellName: 'look-a', cellColor: '#d97757', actionKey: 'usunąć folder projektów {target} (projekty zostają)', target: 'Archive' }), true)`);
      await waitFor(page, `!!document.querySelector(${js(tid('dialog-mcp-app'))})`, 10000, 'the question of the agent');
      await settle(page);
      await sleep(200); // The button colours have a short transition.
    },
    check: (page) => checkDialog(page, 'dialog-mcp-app', 'dialog-mcp-app-deny'),
  },
  {
    // Plan 02 DS-6.8: the search across conversations (seedConversation) with a query, one hit and its transcript.
    id: 'conversation-search',
    root: tid('dialog-conversation-search'),
    async open(page, ctx) {
      seedConversation(ctx);
      await openDialog(page, `{ modal: { kind: 'conversations' } }`, 'dialog-conversation-search');
      await page.evaluate(`(() => {
        const input = document.querySelector(${js(tid('conv-query'))});
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'palette');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await waitFor(page, `!!document.querySelector(${js(`${tid('dialog-conversation-search')} [role="option"] mark`)}) && !!document.querySelector(${js(tid('conv-msg'))})`, 30000, 'the found conversation');
      await settle(page);
    },
    check: (page) => checkDialog(page, 'dialog-conversation-search', 'conv-query'),
  },
  {
    // Plan 02 DS-6.8: "What's new" with the release notes, or with its message when GitHub cannot be reached.
    id: 'changelog',
    root: tid('dialog-changelog'),
    async open(page) {
      await openDialog(page, `{ modal: { kind: 'changelog' } }`, 'dialog-changelog');
      await waitFor(page, `!!document.querySelector(${js(`${tid('dialog-changelog')} section, ${tid('dialog-changelog')} [role="alert"]`)}) && !document.querySelector(${js(`${tid('dialog-changelog')} .ui-spinner`)})`, 30000, 'the release notes');
      await settle(page);
    },
    check: (page) => checkDialog(page, 'dialog-changelog', 'dialog-changelog'),
  },
  {
    // Plan 02 DS-6.8: the first screen of a new installation; the language list has the focus.
    id: 'language-setup',
    root: tid('language-setup'),
    open: (page) => breakStore(page, '(s) => ({ ...s, settings: { ...s.settings, language: null } })', 'language-setup'),
    check: (page) => page.evaluate(`document.activeElement?.id === 'setup-language' ? [] : ['the focus is on ' + (document.activeElement?.id || document.activeElement?.tagName)]`),
  },
  {
    // Plan 02 DS-6.8: the main area without a project. A real change of the state (the app sends its own state again after a change it did
    // not make), taken back by `close`.
    id: 'start',
    root: tid('start-screen'),
    async open(page) {
      await openApp(page);
      await page.evaluate(`(() => {
        const store = window.__mc.useStore.getState();
        window.__lookProjects = store.s.projects;
        store.update((st) => ({ ...st, projects: [], activeProjectId: null }));
        return true;
      })()`);
      await waitFor(page, `!!document.querySelector(${js(tid('start-screen'))})`, 20000, 'the start screen');
      await settle(page);
    },
    async close(page) {
      await page.evaluate(`(window.__mc.useStore.getState().update((st) => ({ ...st, projects: window.__lookProjects, activeProjectId: 'look' })), true)`);
    },
  },
  {
    // Plan 02 DS-6.8: the window that failed to draw: the state throws on a field that the frame of the window reads itself (App.tsx; what
    // a panel reads fails in the boundary of that panel), so its boundary (main.tsx) shows the fallback.
    id: 'window-fallback',
    root: tid('window-fallback'),
    open: (page) => breakStore(page, `(s) => Object.defineProperty({ ...s }, 'sidebarWidth', { get() { throw new Error('look check: the window fails on purpose'); } })`, 'window-fallback'),
    check: (page) => page.evaluate(`(() => {
      const box = document.querySelector(${js(tid('window-fallback'))}).getBoundingClientRect();
      return Math.abs(box.height - innerHeight) > 1 || Math.abs(box.width - innerWidth) > 1 ? ['the fallback is ' + box.width + 'x' + box.height + ', not the whole window'] : [];
    })()`),
  },
  {
    // Plan 02 DS-6.9: a file tab in its own window: the title bar with the tab and "attach back" as in the main window, the editor
    // under it to the bottom of the window. What the editor paints is checked by the editor's own surface, not here.
    id: 'detached',
    root: tid('detached-window'),
    allow: [tid('file-pane'), '.file-type-icon'],
    async open(page, ctx) {
      await openApp(page);
      await page.evaluate(`window.__mc.files.openFile('look', 'README.md').then(() => true)`);
      const key = await page.evaluate(`'file:' + window.__mc.useFileStore.getState().activeFileId`);
      const shown = await openDetached(page, ctx, key);
      await waitFor(shown, `!!document.querySelector(${js(`${tid('detached-window')} ${tid('file-editor')}`)}) && window.__mc.useFileStore.getState().documents[0]?.status === 'ready'`, 60000, 'the file in the detached window');
      await settle(shown);
      return shown;
    },
    async check(shown) {
      return shown.evaluate(`(() => {
        ${TOKEN_PROBE}
        const out = [];
        const bar = document.querySelector(${js(tid('detached-titlebar'))}), tab = document.querySelector(${js(tid('detached-tab'))}), attach = document.querySelector(${js(tid('detached-attach'))});
        if (!bar || !tab || !attach) return ['the title bar, its tab or "attach back" is missing'];
        const bars = getComputedStyle(bar), tabs = getComputedStyle(tab);
        if (bars.backgroundColor !== token('--surface-chrome')) out.push('the title bar is ' + bars.backgroundColor + ', not --surface-chrome');
        if (bars.borderBottomColor !== token('--border-subtle')) out.push('the title bar line is ' + bars.borderBottomColor + ', not --border-subtle');
        if (tabs.backgroundColor !== token('--surface-card')) out.push('the tab is ' + tabs.backgroundColor + ', not --surface-card');
        const height = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-h-sm'));
        for (const [name, el] of [['the tab', tab], ['"attach back"', attach]]) {
          const box = el.getBoundingClientRect(), b = bar.getBoundingClientRect();
          if (Math.abs(box.height - height) > 0.5) out.push(name + ' is ' + box.height + 'px high, not ' + height + 'px');
          if (box.left < b.left || box.right > b.right - parseFloat(bars.paddingRight) + 0.5) out.push(name + ' leaves the title bar or runs under the caption buttons');
        }
        const body = document.querySelector(${js(tid('file-pane'))})?.getBoundingClientRect();
        if (!body || Math.abs(body.bottom - innerHeight) > 1 || Math.abs(body.top - bar.getBoundingClientRect().bottom) > 1) out.push('the file does not fill the window under the title bar');
        return out;
      })()`);
    },
    async close(page) {
      // Back into the main window, and the file closed there: the next surface finds the grid alone.
      await page.evaluate(`(${DETACHED_WINDOWS}.forEach((w) => window.__mc.detach.requestAttach(w.id)), true)`);
      await waitFor(page, `${DETACHED_WINDOWS}.length === 0`, 20000, 'the tab back in the main window');
      await waitFor(page, `(() => {
        const files = window.__mc.useFileStore.getState().documents.filter((d) => !d.db); // a table tab of an earlier surface has unsaved edits and would ask
        if (!files.length) return false;
        return Promise.all(files.map((d) => window.__mc.files.closeFile(d.id))).then((closed) => closed.every(Boolean));
      })()`, 20000, 'the file closed');
    },
  },
];
