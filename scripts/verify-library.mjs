// Real-app check of the Library column (1.3.0, LB-2.4) on the `check` build with the `library` switch on: a scratch data dir
// seeded with notes and snippets the way 1.2.8 left them (one snippet id colliding with a note's), one grid with one shell
// cell, and a scratch home; the window stays off screen. Checks, in order (the first failure ends the run and names itself):
//   1. the panel shows 6 items (the other project's note hidden, the colliding prompt kept under a new id), ids unique;
//   2. search: #ops, typ:prompt, type:notes;  3. the chips: notes, prompts, pinned, this project;
//   4. a prompt card click runs it in the cell;  5. a prompt's variables filled in the editor and sent;
//   6. a note dragged onto the cell is pasted without Enter, a prompt dragged within the prompts moves, never onto a note;
//   7. a note turned into a prompt keeps its id;  8. a prompt opened in a strip tab;
//   9. the title bar button hides the column, Ctrl+Shift+O opens it on the notes;  10. screenshots;
//  11. after a normal quit state.json holds what 1.2.8 reads (libraryOpen, notesOpen, snippetsOpen false, ids unique);
//  12. an empty library on a fresh data dir shows its empty state; nothing new in the real profile.
//
//   npm run build:check && node scripts/verify-library.mjs        (--keep leaves the scratch dir for inspection)
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { openRight } from './demo-workspace.mjs';
import { ensureShots, quitApp } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const keep = process.argv.includes('--keep');
const CELL = 'c1';
const CARD = (id) => tid(`library-card-${id}`);
const CARDS = `${tid('library-list')} ${tidStart('library-card-')}`;

/** A named check: throws with its name, so the run stops at the first one that fails. */
function expect(name, ok, detail = '') {
  if (!ok) throw new Error(`${name}${detail ? `: ${detail}` : ''}`);
  console.log(`PASS ${name}`);
}

function seedState(dir, projectDir, { notes, snippets }) {
  const area = { col: 0, row: 0, colSpan: 1, rowSpan: 1 };
  writeFileSync(join(dir, 'state.json'), js({
    version: 1,
    activeProjectId: 'p',
    projects: [{
      id: 'p', name: 'Library', path: projectDir, color: '#3b82f6', archive: [], activeTabId: 't',
      tabs: [{ id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [area] }, cells: [{ id: CELL, name: 'Shell', profileId: 'shell' }] }],
    }],
    profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
    notes,
    snippets,
    presets: [],
    settings: { language: 'pl', agentModeIntroDismissed: true, fontSize: 12, ...(process.platform === 'win32' ? { shell: 'cmd' } : {}), lastProfileId: 'shell', backgroundLoad: 'off' },
    sidebarCollapsed: true,
    snippetsOpen: true,
    notesOpen: true,
  }));
}

const t0 = Date.now() - 60_000;
const NOTES = [
  { id: 'n-global', name: 'Deploy', text: 'deploy notes #ops', updatedAt: t0 },
  { id: 'n-pinned', name: 'Pinned', text: 'echo LIB_NOTE_DROP', pinned: true, updatedAt: t0 },
  { id: 'n-project', name: 'Project note', text: 'only in p', projectId: 'p', updatedAt: t0 },
  { id: 'n-other', name: 'Other project', text: 'only in q', projectId: 'q', updatedAt: t0 },
];
const SNIPPETS = [
  { id: 's-echo', name: 'Echo', text: 'echo LIB_SENT_1', autoSend: true },
  { id: 's-vars', name: 'Vars', text: 'echo {{word:LIB_VAR}}', autoSend: true, tags: ['Ops'] },
  { id: 'n-global', name: 'Clash', text: 'echo clash', autoSend: false },
];

const scratch = mkdtempSync(join(tmpdir(), 'unimux-library-'));
const markersBefore = realProfileMarkers();
const shots = ensureShots();
let child = null;
let page = null;

/** Starts the app on `dataDir` and connects to its page. */
async function start(dataDir, home) {
  const port = await freePort();
  child = launchApp({ dataDir, scratch: home, port });
  page = await connectPage(port, { timeoutMs: 60000 });
  await page.send('Page.enable').catch(() => undefined);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  return page;
}

const ev = (expression) => page.evaluate(expression);
const until = (expression, label, ms = 15000) => waitFor(page, expression, ms, label);
const click = (selector) => ev(`(() => { const el = document.querySelector(${js(selector)}); if (!el) return false; el.click(); return true; })()`);
const count = (selector) => ev(`document.querySelectorAll(${js(selector)}).length`);
const state = () => ev('window.__mc.useStore.getState().s');
const shot = async (name) => {
  await sleep(250);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
};
/** Sets a React text field's value as typing would (the native setter, then an input event). */
const fill = (selector, value) => ev(`(() => {
  const el = document.querySelector(${js(selector)});
  if (!el) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${js(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
/** The cell's terminal text (its buffer; the DOM rows when the terminal is not reachable). */
const termText = () => ev(`(() => {
  const x = window.__mc.terminals?.xterm(${js(CELL)});
  if (!x) return document.querySelector(${js(`${tid(`cell-${CELL}`)} .xterm-rows`)})?.textContent ?? '';
  const b = x.buffer.active;
  const lines = [];
  for (let y = 0; y < b.length; y++) lines.push(b.getLine(y)?.translateToString(true) ?? '');
  return lines.join('\\n');
})()`);
const occurrences = (text, word) => text.split(word).length - 1;
const center = (selector, fy = 0.5) => ev(`(() => {
  const el = document.querySelector(${js(selector)});
  if (!el) return null;
  el.scrollIntoView({ block: 'nearest' });
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * ${fy}) };
})()`);

/**
 * An HTML5 drag from one point to another as a mouse gives it (CDP Input.setInterceptDrags catches the drag the page starts
 * and drops it back where we say; see htmlDrag in verify-tauri-w3.mjs). `inspect` runs after the drag is over the target and
 * before the drop.
 */
async function htmlDrag(from, to, { inspect } = {}) {
  let intercepted = null;
  const listener = (m) => { if (m.method === 'Input.dragIntercepted') intercepted = m.params.data; };
  page.onEvent(listener);
  await page.send('Input.setInterceptDrags', { enabled: true });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 6 && !intercepted; i++) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(from.x + ((to.x - from.x) * i) / 6), y: Math.round(from.y + ((to.y - from.y) * i) / 6), button: 'left', buttons: 1 });
  }
  const started = Date.now();
  while (!intercepted && Date.now() - started < 3000) await sleep(50);
  const data = intercepted;
  let seen;
  if (data) {
    for (const type of ['dragEnter', 'dragOver', 'dragOver']) await page.send('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data });
    await sleep(150);
    seen = inspect ? await inspect() : undefined;
    await page.send('Input.dispatchDragEvent', { type: 'drop', x: to.x, y: to.y, data });
  }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  await page.send('Input.setInterceptDrags', { enabled: false });
  await sleep(300);
  return { data, seen };
}

/** Ctrl+Shift+<key> (Cmd on macOS) as a real key press. */
async function chord(key) {
  const modifiers = (process.platform === 'darwin' ? 4 : 2) | 8;
  const code = `Key${key.toUpperCase()}`;
  const vk = key.toUpperCase().charCodeAt(0);
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers, key: key.toUpperCase(), code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key: key.toUpperCase(), code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}

async function quit() {
  if (!child) return;
  await quitApp({ child, evaluate: page.evaluate }).catch(() => killTree(child));
  page?.close();
  child = null;
}

try {
  // ── First run: the seeded library ───────────────────────────────────────────────────────────────────────────────
  const data = join(scratch, 'data');
  const project = join(scratch, 'project');
  for (const dir of [data, project, join(scratch, 'home')]) mkdirSync(dir, { recursive: true });
  seedState(data, project, { notes: NOTES, snippets: SNIPPETS });
  await start(data, join(scratch, 'home'));

  // 1. The panel and its items.
  await until(`!!document.querySelector(${js(tid('library-panel'))})`, 'library-panel', 60000);
  await until(`document.querySelector(${js(tid('library-list'))})?.dataset.total === '6'`, 'library-list data-total 6').catch(async () => {
    throw new Error(`library-list data-total is ${await ev(`document.querySelector(${js(tid('library-list'))})?.dataset.total`)}, expected 6`);
  });
  const ids = await ev(`[...document.querySelectorAll(${js(CARDS)})].map((el) => el.dataset.testid)`);
  expect('every library card id is unique', new Set(ids).size === ids.length && ids.length === 6, js(ids));
  expect('library-card-n-global is the note', (await ev(`document.querySelector(${js(CARD('n-global'))})?.dataset.kind`)) === 'note');
  expect('the other project\'s note is hidden', (await count(CARD('n-other'))) === 0);

  // 2. Search.
  const SEARCH = `${tid('library-search')} input`;
  for (const [query, want] of [['#ops', 2], ['typ:prompt', 3], ['type:notes', 3], ['', 6]]) {
    await fill(SEARCH, query);
    await until(`document.querySelectorAll(${js(CARDS)}).length === ${want}`, `search "${query}" shows ${want} cards`).catch(async () => {
      throw new Error(`search "${query}" shows ${await count(CARDS)} cards, expected ${want}`);
    });
    console.log(`PASS search "${query}" shows ${want} cards`);
  }

  // 3. The chips.
  for (const [filter, want] of [['notes', 3], ['prompts', 3], ['all', 6]]) {
    if (!(await click(tid(`library-filter-${filter}`)))) throw new Error(`library-filter-${filter} is missing`);
    await until(`document.querySelectorAll(${js(CARDS)}).length === ${want}`, `filter ${filter} shows ${want} cards`).catch(async () => {
      throw new Error(`filter ${filter} shows ${await count(CARDS)} cards, expected ${want}`);
    });
    console.log(`PASS filter ${filter} shows ${want} cards`);
  }

  // 4. A prompt card runs in the active cell (the cell's shell is up first).
  await until(`(() => { const x = window.__mc.terminals?.xterm(${js(CELL)}); if (!x) return false; const b = x.buffer.active; for (let y = 0; y < b.length; y++) if (b.getLine(y)?.translateToString(true).trim()) return true; return false; })()`, 'the shell prompt in the cell', 30000);
  await sleep(1000);
  await click(CARD('s-echo'));
  const sent = await waitFor(page, `(() => { const x = window.__mc.terminals?.xterm(${js(CELL)}); const b = x?.buffer.active; if (!b) return false; let t = ''; for (let y = 0; y < b.length; y++) t += (b.getLine(y)?.translateToString(true) ?? '') + '\\n'; return t.split('LIB_SENT_1').length - 1 >= 2; })()`, 10000, 'LIB_SENT_1 twice in the terminal').then(() => true, () => false);
  expect('clicking library-card-s-echo pastes and runs it (LIB_SENT_1 twice in the terminal)', sent, js((await termText()).slice(-400)));

  // 5. A prompt's variables: filled in the editor and sent.
  await click(tid('library-edit-s-vars'));
  await until(`!!document.querySelector(${js(`${tid('library-panel')} ${tid('library-editor')}[data-kind="prompt"]`)})`, 'library-editor of s-vars');
  const VAR = tid('library-var-word');
  await until(`!!document.querySelector(${js(VAR)})`, 'library-var-word');
  const varShown = await ev(`(() => { const el = document.querySelector(${js(VAR)}); return el.value || el.placeholder; })()`);
  expect('library-var-word shows LIB_VAR', varShown === 'LIB_VAR', varShown);
  await shot('library-editor-prompt');
  await fill(VAR, 'LIB_FILLED');
  await until(`document.querySelector(${js(tid('library-filled'))})?.textContent.includes('LIB_FILLED')`, 'the filled preview');
  await click(tid('library-send-cell'));
  const filled = await waitFor(page, `(() => { const x = window.__mc.terminals?.xterm(${js(CELL)}); const b = x?.buffer.active; if (!b) return false; for (let y = 0; y < b.length; y++) if ((b.getLine(y)?.translateToString(true) ?? '').includes('LIB_FILLED')) return true; return false; })()`, 10000, 'LIB_FILLED in the terminal').then(() => true, () => false);
  expect('library-send-cell puts LIB_FILLED into the terminal', filled, js((await termText()).slice(-400)));
  await click(tid('library-back'));
  await until(`!!document.querySelector(${js(tid('library-list'))})`, 'the list after library-back');

  // 6. Dragging: a note onto the cell (pasted, not run), a prompt within the prompts, never onto a note.
  const before = occurrences(await termText(), 'LIB_NOTE_DROP');
  const note = await center(CARD('n-pinned'));
  const cell = await center(`${tid(`cell-${CELL}`)} .xterm`);
  if (!note || !cell) throw new Error('drag: library-card-n-pinned or the cell is missing');
  const dropped = await htmlDrag(note, cell);
  if (!dropped.data) throw new Error('drag: the page started no drag from library-card-n-pinned');
  await sleep(1500);
  const after = occurrences(await termText(), 'LIB_NOTE_DROP');
  expect('a note dragged onto the cell pastes echo LIB_NOTE_DROP without running it (once)', after - before === 1, `before ${before}, after ${after}`);
  const order = async () => (await state()).snippets.map((x) => x.id);
  const echo = await center(CARD('s-echo'));
  const vars = await center(CARD('s-vars'), 0.75);
  await htmlDrag(echo, vars);
  const moved = await order();
  expect('s-echo dropped on the lower half of s-vars moves below it', moved.indexOf('s-echo') > moved.indexOf('s-vars'), js(moved));
  const echo2 = await center(CARD('s-echo'));
  const noteTarget = await center(CARD('n-global'), 0.75);
  const onNote = await htmlDrag(echo2, noteTarget, { inspect: () => ev(`document.querySelector(${js(CARD('n-global'))}).className`) });
  expect('a prompt dragged over a note card shows no drop line', !/drop-(before|after)/.test(onNote.seen ?? ''), onNote.seen);
  expect('a prompt dropped on a note card changes no order', js(await order()) === js(moved), js(await order()));

  // 7. A note turned into a prompt keeps its id.
  await click(CARD('n-project'));
  await until(`!!document.querySelector(${js(`${tid('library-panel')} ${tid('library-editor')}[data-kind="note"]`)})`, 'library-editor of n-project');
  await click(tid('library-more'));
  await until(`!!document.querySelector(${js(tid('library-convert'))})`, 'the menu of the note');
  await click(tid('library-convert'));
  await until(`!!document.querySelector(${js(`${tid('library-panel')} ${tid('library-editor')}[data-kind="prompt"]`)})`, 'n-project converted');
  await click(tid('library-back'));
  await until(`document.querySelector(${js(CARD('n-project'))})?.dataset.kind === 'prompt'`, 'library-card-n-project with data-kind prompt');
  console.log('PASS library-convert turns n-project into a prompt');

  // 8. A prompt in a strip tab.
  await click(tid('library-edit-s-vars'));
  await until(`!!document.querySelector(${js(`${tid('library-panel')} ${tid('library-editor')}`)})`, 'library-editor of s-vars again');
  await click(tid('library-open-tab'));
  await until(`!!document.querySelector('[data-testid="library-editor"][data-variant="tab"][data-kind="prompt"]')`, 'the strip tab with the prompt editor');
  console.log('PASS library-open-tab opens the prompt in a strip tab');

  // 9. The title bar button and the notes key.
  await click(tid('titlebar-right-panel'));
  await until(`!document.querySelector(${js(tid('library-panel'))})`, 'library-panel hidden by titlebar-right-panel');
  console.log('PASS titlebar-right-panel hides the panel');
  await ev('document.activeElement?.blur(), true');
  await chord('o');
  await until(`!!document.querySelector(${js(tid('library-panel'))})`, 'library-panel opened by Ctrl+Shift+O');
  await until(`document.querySelector(${js(tid('library-filter-notes'))})?.getAttribute('aria-checked') === 'true'`, 'library-filter-notes selected after Ctrl+Shift+O');
  console.log('PASS Ctrl+Shift+O opens the panel on the notes');

  // 10. Screenshots.
  await click(tid('library-filter-all'));
  await until(`document.querySelectorAll(${js(CARDS)}).length === 6`, 'all six cards for the screenshot');
  await shot('library-panel');

  // 11. What a normal quit leaves on disk.
  await quit();
  const saved = JSON.parse(readFileSync(join(data, 'state.json'), 'utf8'));
  const snippetIds = saved.snippets.filter((x) => x && typeof x.id === 'string').map((x) => x.id);
  const noteIds = saved.notes.map((x) => x.id);
  expect('state.json: n-project is a snippet with the same id', snippetIds.includes('n-project') && !noteIds.includes('n-project'), js({ snippetIds, noteIds }));
  expect('state.json: no id in both arrays', !snippetIds.some((id) => noteIds.includes(id)), js({ snippetIds, noteIds }));
  expect('state.json: libraryOpen, notesOpen true and snippetsOpen false', saved.libraryOpen === true && saved.notesOpen === true && saved.snippetsOpen === false,
    js({ libraryOpen: saved.libraryOpen, notesOpen: saved.notesOpen, snippetsOpen: saved.snippetsOpen }));

  // ── Second run: an empty library on a fresh data dir ─────────────────────────────────────────────────────────────
  const empty = join(scratch, 'data-empty');
  const emptyHome = join(scratch, 'home-empty');
  for (const dir of [empty, emptyHome]) mkdirSync(dir, { recursive: true });
  seedState(empty, project, { notes: [], snippets: [] });
  await start(empty, emptyHome);
  await until(`!!document.querySelector(${js(tid('titlebar-right-panel'))})`, 'the title bar', 60000);
  await openRight(page, 'library');
  await until(`!!document.querySelector(${js(tid('library-empty'))})`, 'library-empty');
  expect('library-empty offers a new note first', (await ev(`document.querySelector(${js(`${tid('library-empty')} button`)})?.dataset.testid`)) === 'library-empty-note');
  await shot('library-empty');
  await quit();

  const markersAfter = realProfileMarkers();
  expect('nothing new in the real profile', js(markersAfter) === js(markersBefore), js({ markersBefore, markersAfter }));
  console.log('library: all checks passed');
} catch (error) {
  console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (child) killTree(child);
  page?.close();
  if (!keep) removeScratch(scratch);
  else console.log(`scratch kept in ${scratch}`);
}
