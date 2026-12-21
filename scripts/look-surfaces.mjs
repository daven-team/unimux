// The surfaces of the palette check (scripts/verify-look.mjs, 1.3.0 spec 5.1): how to open each one in the check build, the
// root whose painted colours must all be tokens, and what may paint other colours. Every restyle task appends its surfaces
// here (ids unique, `gallery` first; test/verify-look.test.ts).
//
// LookSurface = { id, root, open(page, ctx), check?(page): Promise<string[]>, allow?: string[] }
//   id     - the name used by `--only` and in the report (`<surface> <selector> <colour>`)
//   root   - a CSS selector; every visible element under it is checked
//   open   - brings the surface on screen (page: the connectPage client of scripts/tauri-app.mjs; ctx: LookContext)
//   check  - optional extra checks; each returned string is reported as an offender of the surface
//   allow  - optional selectors whose elements (and their descendants) may paint colours outside the palette
// LookContext = { dataDir, scratch, project, port }
//
// Never touches the real profile: the check runs on the scratch data dir and home of verify-look.mjs.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tid } from './testids.mjs';
import { sleep, waitFor } from './tauri-app.mjs';

const js = JSON.stringify;

/** The cell ids of the seeded 2x2 grid. */
export const SEED_CELLS = Object.freeze(['look-a', 'look-b', 'look-c', 'look-d']);

/**
 * The state.json of a check run: one project on the scratch git repo `ctx.project` with one 2x2 grid of shell cells, English,
 * the sidebar open. A plain object (the caller writes it), so a surface can start from it and add what it needs.
 */
export function seedState(ctx) {
  const areas = SEED_CELLS.map((_, i) => ({ col: i % 2, row: Math.floor(i / 2), colSpan: 1, rowSpan: 1 }));
  return {
    version: 1,
    activeProjectId: 'look',
    projects: [{
      id: 'look', name: 'Look check', path: ctx.project, color: '#3b82f6', archive: [], activeTabId: 'look-grid',
      tabs: [{ id: 'look-grid', name: 'Grid', layout: { cols: 2, rows: 2, areas }, cells: SEED_CELLS.map((id) => ({ id, name: id, profileId: 'shell' })) }],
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

/** Loads `index.html` with `query` (for example `?gallery=1`, or '' for the app) unless the page is already there. */
export async function navigate(page, query) {
  const current = await page.evaluate('location.pathname + location.search');
  const wanted = `/index.html${query}`;
  if (current === wanted || (query === '' && current === '/')) return;
  await page.send('Page.navigate', { url: `${appOrigin(page)}${wanted}` });
  await waitFor(page, `location.search === ${js(query)} && document.readyState === 'complete'`, 60000, `index.html${query}`);
}

/** Opens the main app window (not the gallery) and waits for the seeded grid's cells. */
export async function openApp(page) {
  await navigate(page, '');
  await waitFor(page, `document.querySelectorAll('[data-cell-id]').length >= ${SEED_CELLS.length}`, 60000, 'the seeded grid');
  await settle(page);
}

/** @type {Array<{ id: string; root: string; open(page: any, ctx: any): Promise<void>; check?(page: any): Promise<string[]>; allow?: string[] }>} */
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
];
