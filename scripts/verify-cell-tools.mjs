// Real-app check of what the terminal grid can do since 1.3.1, on the `check` build: a file named in a terminal opened at its
// line, the way back to the end of a terminal, one large cell with the rest beside it, the line the user has about a cell, their
// own last prompts, a long command that ended out of view, and the keys of these. Its own data folder, home and clipboard file.
//
//   npm run build:check && node scripts/verify-cell-tools.mjs
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeScratch } from './app-env.mjs';
import { launchApp, SCRATCH, sleep } from './ssh-ui-lib.mjs';
import { tid } from './testids.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TUI = resolve(here, 'fixtures/mouse-tui.cjs');
const js = JSON.stringify;
const root = mkdtempSync(join(SCRATCH, '_tmp-cell-tools-'));
const project = join(root, 'project');
for (const dir of ['data', 'project\\src', 'home\\AppData\\Roaming', 'home\\AppData\\Local', 'home\\.claude']) mkdirSync(join(root, dir), { recursive: true });
cpSync(resolve(here, '../test/fixtures/convsearch/claude/projects'), join(root, 'home', '.claude', 'projects'), { recursive: true });
writeFileSync(join(project, 'src', 'a.ts'), Array.from({ length: 120 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join('\n'));
const layout = { cols: 2, rows: 2, areas: [0, 1, 2, 3].map((i) => ({ col: i % 2, row: i >> 1, colSpan: 1, rowSpan: 1 })) };
const cell = (id, more = {}) => ({ id, name: `Cell ${id}`, profileId: 'shell', ...more });
writeFileSync(join(root, 'data', 'state.json'), js({
  version: 1, activeProjectId: 'p', sidebarCollapsed: true, snippetsOpen: false, snippets: [], presets: [],
  projects: [{ id: 'p', name: 'Demo', path: project, color: '#3b82f6', archive: [], activeTabId: 'a', tabs: [
    { id: 'a', name: 'Grid a', layout, cells: [cell('sh'), cell('tui'), cell('three'), cell('four')] },
    { id: 'b', name: 'Grid b', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [cell('other')] },
  ] }],
  profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
  settings: { language: 'en', fontSize: 13, shell: 'powershell', lastProfileId: 'shell', backgroundLoad: 'off', agentModeIntroDismissed: true },
}));

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? ` - ${typeof detail === 'string' ? detail : js(detail)}` : ''}`);
};

let app;
const term = (id) => `window.__mc.terminals.xterm(${js(id)})`;
const ui = (key) => app.evaluate(`window.__mc.useStore.getState().ui.${key}`);
const send = (type, at, more = {}) => app.cdp('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers: 0, ...more });
/** The middle of the first place of `text` in what a terminal shows. */
const place = (id, text) => app.evaluate(`(() => { const x = ${term(id)}; const b = x.buffer.active; const r = x.element.querySelector('.xterm-screen').getBoundingClientRect();
  for (let y = x.rows - 1; y >= 0; y--) { const at = b.getLine(b.viewportY + y)?.translateToString(true).lastIndexOf(${js(text)}) ?? -1;
    if (at >= 0) return { x: r.left + (at + ${text.length} / 2) * r.width / x.cols, y: r.top + (y + .5) * r.height / x.rows }; } return null; })()`);
async function clickText(id, text, modifiers = 0) {
  let at = null;
  for (const end = Date.now() + 20_000; !(at = await place(id, text)) && Date.now() < end; await sleep(200));
  if (!at) throw new Error(`${text} is not on the screen of ${id}`);
  await send('mouseMoved', at, { button: 'none', buttons: 0, modifiers });
  await sleep(900); // the backend looks the file up
  await send('mousePressed', at, { modifiers });
  await send('mouseReleased', at, { modifiers });
  await sleep(400);
}
const press = async (key, code, modifiers = 0, text) => { for (const type of ['keyDown', 'keyUp']) await app.cdp('Input.dispatchKeyEvent', { type, key, code: /^[A-Z]$/.test(key) ? `Key${key}` : key, windowsVirtualKeyCode: code, modifiers, ...(text && type === 'keyDown' ? { text } : {}) }); };
const CTRL_ALT = 1 | 2;
const focus = async (id) => { await app.evaluate(`window.__mc.useStore.setState((st) => ({ ui: { ...st.ui, focusedCellId: ${js(id)} } })), window.__mc.terminals.focus(${js(id)}), true`); await sleep(300); };
const type = async (id, text) => { await focus(id); await app.cdp('Input.insertText', { text }); await sleep(200); await press('Enter', 13, 0, '\r'); };
const hasPrompt = (id) => `(() => { const b = ${term(id)}?.buffer.active; if (!b) return false; return (b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? '').trimEnd().endsWith('>'); })()`;
const show = async (tab) => { await app.evaluate(`window.__mc.useStore.setState((st) => ({ s: { ...st.s, projects: st.s.projects.map((p) => ({ ...p, activeTabId: ${js(tab)} })) } })), true`); await sleep(800); };
const shownLine = `document.querySelector('.cm-activeLine')?.textContent ?? null`;
const closeFile = async () => { await press('W', 87, 2 | 8); await app.until(`!document.querySelector('.cm-editor') && !!${term('sh')}?.element?.isConnected`, 'the grid again'); await sleep(500); };
const rects = () => app.evaluate(`Object.fromEntries(['sh', 'tui', 'three', 'four'].map((id) => { const r = document.querySelector(${js(tid('cell-'))}.replace('cell-', 'cell-' + id)).getBoundingClientRect(); return [id, [r.x, r.y, r.width, r.height].map(Math.round)]; }))`);
const sizes = () => app.evaluate(`Object.fromEntries(['sh', 'tui', 'three', 'four'].map((id) => [id, ${'`${window.__mc.terminals.xterm(id).cols}x${window.__mc.terminals.xterm(id).rows}`'}]))`);
const pictures = async (name) => {
  for (const [width, height] of [[1400, 900], [800, 500]]) {
    await app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    for (const theme of ['dark', 'light']) {
      await app.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      await sleep(700);
      await app.screenshot(`cells-${name}-${theme}-${width}.png`);
    }
  }
  await app.cdp('Emulation.clearDeviceMetricsOverride');
  await sleep(700);
};

try {
  app = await launchApp(root, { MC_CLI_NO_REGISTRY: '1', CLAUDE_CONFIG_DIR: null, CODEX_HOME: null }, [], { main: true });
  await app.main.stubToasts();
  for (const id of ['sh', 'tui', 'three', 'four']) await app.until(hasPrompt(id), `the prompt of ${id}`, 60000);

  // ── a file named in a terminal ──
  await type('sh', `echo 'src/a.ts:42:7 src/gone.ts:3'`);
  await sleep(1500);
  await app.until(hasPrompt('sh'), 'the prompt');
  await focus('three');
  await clickText('sh', 'src/a.ts:42');
  check('the click that brings you to a cell opens no file', !(await app.evaluate(`!!document.querySelector('.cm-editor')`)) && (await ui('focusedCellId')) === 'sh');
  await clickText('sh', 'src/gone.ts:3');
  check('a file that is not there is no link', !(await app.evaluate(`!!document.querySelector('.cm-editor')`)));
  await clickText('sh', 'src/a.ts:42');
  await app.until(`!!document.querySelector('.cm-activeLine')`, 'the editor');
  await sleep(600);
  check('a click opens the file at its line', (await app.evaluate(shownLine)).includes('line42 '), await app.evaluate(shownLine));
  await closeFile();
  await type('tui', `& "${process.execPath}" "${TUI}" "${join(root, 'tui.log')}"`);
  await app.until(`${term('tui')}.modes.mouseTrackingMode === 'any'`, 'the program');
  await sleep(500);
  await clickText('tui', 'src/a.ts:42');
  await app.until(`${term('tui')}.buffer.active.getLine(0).translateToString(true).includes('clicked 4')`, 'the click in the program');
  check('in a program that takes the mouse a click is the program\'s', !(await app.evaluate(`!!document.querySelector('.cm-editor')`)));
  await clickText('tui', 'src/a.ts:42', 2);
  await app.until(`!!document.querySelector('.cm-activeLine')`, 'the editor');
  await sleep(600);
  check('Ctrl and a click open the file', (await app.evaluate(shownLine)).includes('line42 '), await app.evaluate(shownLine));
  await closeFile();

  // ── the way back to the end ──
  const toEnd = `document.querySelector(${js(tid('cell-to-end-sh'))})`;
  await type('sh', '1..200; Start-Sleep 6; 1..25');
  await app.until(`(() => { const b = ${term('sh')}.buffer.active; return b.getLine(b.baseY + b.cursorY - 1)?.translateToString(true) === '200'; })()`, 'the lines', 60000);
  check('at the end there is no button', !(await app.evaluate(`!!${toEnd}`)));
  const middle = await app.evaluate(`(() => { const r = ${term('sh')}.element.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await app.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', ...middle, deltaX: 0, deltaY: -600 });
  await app.until(`!!${toEnd}`, 'the button');
  await app.until(`${toEnd}?.textContent === '26' || ${toEnd}?.textContent === '25'`, 'the count of new lines', 30000).catch(() => {});
  check('scrolled up it counts the new lines', ['25', '26'].includes(await app.evaluate(`${toEnd}?.textContent`)), await app.evaluate(`${toEnd}?.getAttribute('aria-label')`));
  const count = await app.evaluate(`${toEnd}.textContent`);
  await pictures('end');
  check('a terminal that grew and shrank counts the same', (await app.evaluate(`${toEnd}?.textContent`)) === count, await app.evaluate(`${toEnd}?.textContent`));
  await app.evaluate(`${toEnd}.click(), true`);
  await app.until(`!${toEnd}`, 'the button gone');
  check('it leads to the end', await app.evaluate(`(() => { const b = ${term('sh')}.buffer.active; return b.viewportY === b.baseY; })()`));

  // ── one large, the rest beside it ──
  const [placesBefore, sizesBefore] = [await rects(), await sizes()];
  await app.evaluate(`(() => { const t = window.__mc.terminals; window.__resizes = []; const post = t.post.bind(t); t.post = (m) => { if (m.t === 'resize') window.__resizes.push(m.id); return post(m); }; return true; })()`);
  const resizes = async () => { const list = await app.evaluate(`window.__resizes.splice(0)`); return Object.fromEntries([...new Set(list)].map((id) => [id, list.filter((x) => x === id).length])); };
  await focus('three');
  await press('Home', 36, CTRL_ALT);
  await sleep(1500);
  const large = await rects();
  const others = ['sh', 'tui', 'four'].map((id) => large[id]);
  check('the cell in use is large, the rest stand beside it', others.every(([x, , width]) => x >= large.three[0] + large.three[2] && width < large.three[2] / 2) && others[0][1] < others[1][1] && others[1][1] < others[2][1], large);
  const first = await resizes();
  check('every terminal is resized once at most', Object.values(first).every((n) => n === 1) && Object.keys(first).length > 0, first);
  await press('ArrowRight', 39, CTRL_ALT);
  await sleep(400);
  check('an arrow goes to a cell that is seen there', ['sh', 'tui', 'four'].includes(await ui('focusedCellId')), await ui('focusedCellId'));
  await pictures('large');
  await focus('three');
  await press('Home', 36, CTRL_ALT);
  await sleep(1500);
  check('the same key gives the grid back', js(await rects()) === js(placesBefore) && js(await sizes()) === js(sizesBefore), await sizes());

  // ── the line about a cell ──
  await focus('sh');
  await app.evaluate(`document.querySelector(${js(tid('cell-menu-sh'))}).click(), true`);
  await app.until(`!!document.querySelector('[role=menu]')`, 'the menu');
  await sleep(300);
  await app.screenshot('cells-menu.png');
  await app.until(`!!document.querySelector(${js(tid('cell-more'))})`, 'the menu of the cell');
  await app.click(tid('cell-more'));
  await app.until(`[...document.querySelectorAll('[role=menuitem]')].some((e) => e.textContent.trim() === 'Description…')`, 'the rest of the menu');
  await app.evaluate(`[...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent.trim() === 'Description…').click(), true`);
  await app.until(`!!document.querySelector('[role$="dialog"] input')`, 'the question');
  await app.cdp('Input.insertText', { text: 'builds and tests the login' });
  await press('Enter', 13, 0, '\r');
  await sleep(500);
  const note = () => app.evaluate(`window.__mc.useStore.getState().s.projects[0].tabs[0].cells[0].note`);
  check('the line is kept', (await note()) === 'builds and tests the login');
  const tip = `(() => { const e = document.querySelector(${js(tid('cell-sh'))}).querySelector('button[aria-haspopup="menu"]'); return e.title || e.dataset.mcTitle; })()`;
  check('the tooltip of the cell begins with it', (await app.evaluate(tip)).startsWith('builds and tests the login\n'), await app.evaluate(tip));

  // ── the own last prompts ──
  await focus('four');
  await press('Insert', 45, CTRL_ALT);
  const row = tid('prompt-history-row');
  await app.until(`document.querySelectorAll(${js(row)}).length > 1`, 'the prompts', 60000);
  await sleep(500);
  await pictures('prompts');
  const texts = await app.evaluate(`[...document.querySelectorAll(${js(row)})].map((e) => e.querySelector('[data-testid="prompt-history-text"]').textContent)`);
  const wanted = texts.find((text) => !text.includes('\n') && text.length < 60);
  await app.cdp('Input.insertText', { text: wanted });
  await sleep(500);
  await press('Enter', 13);
  await app.until(`!document.querySelector('[role$="dialog"]')`, 'the list closed');
  const line = `(() => { const b = ${term('four')}.buffer.active; let y = b.baseY + b.cursorY; while (b.getLine(y).isWrapped) y--; let text = ''; for (; y <= b.baseY + b.cursorY; y++) text += b.getLine(y).translateToString(false); return text.trimEnd(); })()`;
  await app.until(`${line}.endsWith(${js(wanted.slice(-20))})`, 'the prompt in the cell').catch(() => {});
  await sleep(500);
  const typed = await app.evaluate(line);
  check('Enter puts the prompt into the cell and does not send it', typed.endsWith(wanted.slice(-20)), typed);

  // ── to and fro between two cells ──
  await focus('sh');
  await press('Backspace', 8, CTRL_ALT);
  await sleep(500);
  check('the key goes back to the previous cell', (await ui('focusedCellId')) === 'four', await ui('focusedCellId'));

  // ── a long command that ended out of view ──
  const toasts = async () => (await app.main.toasts()).map(({ title, body }) => `${title} | ${body}`);
  await type('sh', 'Start-Sleep 7');
  await show('b');
  await sleep(11_000);
  check('a command of seven seconds is no news', (await toasts()).length === 0, await toasts());
  await show('a');
  await type('sh', 'Start-Sleep 32; cmd /c exit 3');
  await focus('three'); // the news stays until the cell itself is looked at
  await show('b');
  for (const end = Date.now() + 60_000; Date.now() < end && !(await toasts()).length; await sleep(500));
  check('a long one that failed says so, with its time', /Cell sh: exit code 3 · Worked for \d/.test((await toasts())[0] ?? ''), await toasts());
  await show('a');
  const state = await app.evaluate(`document.querySelector(${js(tid('cell-head-sh'))}).querySelector('[data-testid^="status-"][data-state]')?.textContent ?? null`);
  check('and so does its header', /^exit code 3 · \d/.test(state ?? ''), state);
  await pictures('long');
} catch (error) {
  failed++;
  console.log(`FAIL ${error.stack}`);
  await app?.screenshot('cells-failed.png').catch(() => {});
} finally {
  await app?.close();
  removeScratch(root);
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
