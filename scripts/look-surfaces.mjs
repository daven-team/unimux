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
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratchHome } from './app-env.mjs';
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
    settings: { language: 'en', fontSize: 12, shell: process.platform === 'win32' ? 'cmd' : 'bash', lastProfileId: 'shell', backgroundLoad: 'off' },
    sidebarCollapsed: false, snippetsOpen: false,
  };
}

/** Makes `ctx.project` a git repository with one commit (its own empty global config, a scratch author). */
export function initProjectRepo(ctx) {
  mkdirSync(ctx.project, { recursive: true });
  const gitConfig = join(ctx.scratch, 'gitconfig');
  writeFileSync(gitConfig, '');
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Look Check', GIT_AUTHOR_EMAIL: 'look@example.com', GIT_COMMITTER_NAME: 'Look Check', GIT_COMMITTER_EMAIL: 'look@example.com',
  };
  const git = (...args) => execFileSync('git', args, { cwd: ctx.project, env, windowsHide: true, stdio: 'ignore' });
  writeFileSync(join(ctx.project, 'README.md'), '# Look check\n\nA scratch project for the palette check.\n');
  git('init', '-q', '-b', 'main');
  git('add', 'README.md');
  git('-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Add the readme');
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
 * Opens the main app window (not the gallery), closes the palette, the tab switcher and the dialogs an earlier surface left open, and
 * waits for the seeded grid's cells.
 */
export async function openApp(page) {
  await navigate(page, '');
  await waitFor(page, `document.querySelectorAll('[data-cell-id]').length >= ${SEED_CELLS.length}`, 60000, 'the seeded grid');
  await page.evaluate(`(() => {
    if (document.querySelector(${js(tid('dialog-tab-switcher'))})) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    window.__mc.useStore.getState().setUi({ palette: false, modal: null, dialog: null, install: null });
    for (const d of window.__mc.mcpDialogs.dialogQueue()) window.__mc.mcpDialogs.dropDialog(d.id);
    return true;
  })()`);
  await waitFor(page, `!document.querySelector(${js(tidStart('dialog-'))})`, 10000, 'no overlay');
  await settle(page);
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
    // --surface-card in --text-primary, the others in --text-secondary. The project chip shows the user's own colour; the
    // masks of the status marks hold luminance, not paint (as in the `cell` surface).
    id: 'workspace-tabs',
    root: tid('workspace-tabs'),
    allow: [tid('tab-project'), 'mask'],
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
    // Plan 02 CL-2.4: the status bar (version, update state, background loading, "What's new") on the chrome surface with
    // its subtle top line.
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
        if (bar.getBoundingClientRect().bottom > innerHeight + 0.5) out.push('the status bar ends below the window');
        return out;
      })()`);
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
    // Settings tab gives the strip a second tab.
    id: 'tab-switcher',
    root: tid('dialog-tab-switcher'),
    async open(page) {
      await openApp(page);
      await page.evaluate(`(window.__mc.useStore.getState().setUi({ settingsTabOpen: true, settingsActive: false }), true)`);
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
    // Plan 02 CL-2.7: the new grid dialog on its default 2x2 with the first cell marked for a merge. It opens on the chosen size;
    // the profile dots show the user's own colours ([data-user-color]).
    id: 'dialog-grid',
    root: tid('dialog-grid'),
    async open(page) {
      await openDialog(page, `{ modal: { kind: 'grid', projectId: 'look' } }`, 'dialog-grid');
      await page.evaluate(`(document.querySelector(${js(`${tid('dialog-grid-preview')} button`)}).click(), true)`);
      await settle(page);
    },
    async check(page) {
      const out = await checkDialog(page, 'dialog-grid', '');
      return [...out, ...await page.evaluate(`(() => {
        const out = [];
        const dialog = document.querySelector(${js(tid('dialog-grid'))});
        const focus = document.activeElement;
        if (focus?.getAttribute('role') !== 'radio' || focus.textContent !== '2×2') out.push('the focus is not on the chosen size');
        for (const part of dialog.querySelectorAll('[role="radiogroup"], ' + ${js(tid('dialog-grid-cells'))})) if (part.scrollWidth > part.clientWidth + 1) out.push((part.dataset.testid || part.getAttribute('aria-label')) + ' is cut off');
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
          if (input.clientWidth < 50) out.push('the find field shows ' + input.clientWidth + 'px of text in a cell of ' + width + 'px');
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
    // Plan 02 DS-6.8: the sign-in window of Claude Code while the sign-in runs (the silent stand-in of lookEnv): its terminal, the
    // line about the pasted code and the waiting state.
    id: 'dialog-auth',
    root: tid('dialog-auth'),
    allow: [`${tid('auth-terminal')} .xterm`],
    async open(page) {
      await openDialog(page, `{ modal: { kind: 'auth', provider: 'claude', target: { type: 'new' } } }`, 'dialog-auth');
      await waitFor(page, `!!document.querySelector(${js(tid('dialog-auth-paste'))})`, 20000, 'the running sign-in');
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
    // Plan 02 DS-6.8: the main area without a project.
    id: 'start',
    root: tid('start-screen'),
    open: (page) => breakStore(page, '(s) => ({ ...s, projects: [], activeProjectId: null })', 'start-screen'),
  },
  {
    // Plan 02 DS-6.8: the window that failed to draw: the state throws on a field that only the frame of the window reads, so its
    // boundary (main.tsx) shows the fallback.
    id: 'window-fallback',
    root: tid('window-fallback'),
    open: (page) => breakStore(page, `(s) => Object.defineProperty({ ...s }, 'sidebarCollapsed', { get() { throw new Error('look check: the window fails on purpose'); } })`, 'window-fallback'),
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
    allow: ['.file-pane', '.file-type-icon'],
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
        const at = (id) => document.querySelector('[data-testid="' + id + '"]');
        const bar = at('detached-titlebar'), tab = at('detached-tab'), attach = at('detached-attach');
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
        const body = document.querySelector('.file-pane')?.getBoundingClientRect();
        if (!body || Math.abs(body.bottom - innerHeight) > 1 || Math.abs(body.top - bar.getBoundingClientRect().bottom) > 1) out.push('the file does not fill the window under the title bar');
        return out;
      })()`);
    },
    async close(page) {
      // Back into the main window, and the file closed there: the next surface finds the grid alone.
      await page.evaluate(`(${DETACHED_WINDOWS}.forEach((w) => window.__mc.detach.requestAttach(w.id)), true)`);
      await waitFor(page, `${DETACHED_WINDOWS}.length === 0`, 20000, 'the tab back in the main window');
      await waitFor(page, `(() => {
        const files = window.__mc.useFileStore.getState().documents;
        if (!files.length) return false;
        return Promise.all(files.map((d) => window.__mc.files.closeFile(d.id))).then((closed) => closed.every(Boolean));
      })()`, 20000, 'the file closed');
    },
  },
];
