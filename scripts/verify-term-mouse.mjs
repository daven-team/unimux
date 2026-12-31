// Real-app check of the mouse and the clipboard in the terminals, on the `check` build: a small program that takes the mouse
// the way Claude Code does on its full screen (scripts/fixtures/mouse-tui.cjs), clicked and dragged over CDP. Then again after
// what used to lose the modes of a program (a page loaded anew, a grid moved to its own window and back), at 150 percent and
// with a larger font, and the search, the links and the last output of a shell. Its own data folder, home and clipboard file.
//
//   npm run build:check && node scripts/verify-term-mouse.mjs
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeScratch } from './app-env.mjs';
import { launchApp, SCRATCH, sleep } from './ssh-ui-lib.mjs';
import { connectPage } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const TUI = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/mouse-tui.cjs');
const js = JSON.stringify;
const root = mkdtempSync(join(SCRATCH, '_tmp-term-mouse-'));
for (const dir of ['data', 'project', 'home\\AppData\\Roaming', 'home\\AppData\\Local']) mkdirSync(join(root, dir), { recursive: true });
const layout = { cols: 2, rows: 1, areas: [0, 1].map((col) => ({ col, row: 0, colSpan: 1, rowSpan: 1 })) };
const grid = (id, cells) => ({ id, name: `Grid ${id}`, layout, cells: cells.map((cell) => ({ id: cell, name: `Cell ${cell}`, profileId: 'shell' })) });
writeFileSync(join(root, 'data', 'state.json'), js({
  version: 1, activeProjectId: 'p', sidebarCollapsed: true, snippetsOpen: false, snippets: [], presets: [],
  projects: [{ id: 'p', name: 'Demo', path: join(root, 'project'), color: '#3b82f6', archive: [], activeTabId: 'a', tabs: [grid('a', ['tui', 'sh']), grid('b', ['other', 'spare'])] }],
  profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
  settings: { language: 'en', fontSize: 13, shell: 'cmd', lastProfileId: 'shell', backgroundLoad: 'off', agentModeIntroDismissed: true },
}));

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? ` - ${typeof detail === 'string' ? detail : js(detail)}` : ''}`);
};

const log = join(root, 'tui.log');
const events = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
const clipFile = join(root, 'data', 'test-clipboard.json');
const clip = () => (existsSync(clipFile) ? JSON.parse(readFileSync(clipFile, 'utf8')).text : null);
const setClip = (text) => writeFileSync(clipFile, js({ text, secret: false }));

let app;
/** The page the terminal is in: the main window's or a detached one's. */
let page;
const term = (id) => `window.__mc.terminals.xterm(${js(id)})`;
const cell = (id, col, row) => page.evaluate(`(() => { const x = ${term(id)}; const r = x.element.querySelector('.xterm-screen').getBoundingClientRect();
  return { x: r.left + (${col} + .5) * r.width / x.cols, y: r.top + (${row} + .5) * r.height / x.rows }; })()`);
const send = (type, at, more = {}) => page.cdp('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers: 0, ...more });
const move = (at) => send('mouseMoved', at, { button: 'none', buttons: 0 });
async function click(id, col, row, more = {}) {
  const at = await cell(id, col, row);
  await move(at);
  await sleep(80);
  await send('mousePressed', at, more);
  await send('mouseReleased', at, more);
  await sleep(250);
}
async function drag(id, from, to, more = {}) {
  const [a, b] = [await cell(id, ...from), await cell(id, ...to)];
  await send('mousePressed', a, more);
  for (let i = 1; i <= 6; i++) { await send('mouseMoved', { x: a.x + ((b.x - a.x) * i) / 6, y: a.y + ((b.y - a.y) * i) / 6 }, more); await sleep(20); }
  await send('mouseReleased', b, more);
  await sleep(300);
}
/** The machine may be busy: what a program answers is waited for. */
async function eventually(read, isRight, ms = 10_000) {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    const value = await read();
    if (isRight(value) || Date.now() > end) return value;
  }
}
const firstLine = (id) => page.evaluate(`(() => { const b = ${term(id)}.buffer.active; return b.getLine(b.viewportY).translateToString(true); })()`);
const modes = (id) => page.evaluate(`(() => { const x = ${term(id)}; return [x.modes.mouseTrackingMode, x.buffer.active.type, x.modes.bracketedPasteMode, x.modes.sendFocusMode].join(' '); })()`);
const TAKEN = 'any alternate true true';
const until = async (expression, label, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await page.evaluate(expression).catch(() => false)) return;
  throw new Error(`timeout: ${label}`);
};
const hasPrompt = (id) => `(() => { const b = ${term(id)}?.buffer.active; if (!b) return false; const l = b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? ''; return l.trimEnd().endsWith('>'); })()`;
const type = async (id, text) => {
  await page.evaluate(`window.__mc.terminals.focus(${js(id)}), true`);
  await page.cdp('Input.insertText', { text });
  await sleep(150);
  for (const kind of ['keyDown', 'keyUp']) await page.cdp('Input.dispatchKeyEvent', { type: kind, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(kind === 'keyDown' ? { text: '\r' } : {}) });
};
const key = async (name, code) => { for (const kind of ['keyDown', 'keyUp']) await page.cdp('Input.dispatchKeyEvent', { type: kind, key: name, code: name, windowsVirtualKeyCode: code }); };

/** A click and a drag in the program: it answers the one, the text of the other is on the clipboard. */
async function worksIn(where, id = 'tui') {
  check(`${where}: the program still has the mouse, its screen and paste marks`, (await modes(id)) === TAKEN, await modes(id));
  setClip('before');
  await click(id, 5, 2);
  await eventually(() => firstLine(id), (line) => line.includes('clicked 0'));
  await click(id, 5, 4);
  const clicked = await eventually(() => firstLine(id), (line) => line.includes('clicked 2'));
  check(`${where}: a click reaches the row under the pointer`, clicked.includes('clicked 2'), clicked);
  // A hand that is not still, at the edge of a cell: two pixels, and the program would hear the next cell.
  const edge = await cell(id, 5.45, 3);
  await send('mousePressed', edge);
  await send('mouseMoved', { x: edge.x + 2, y: edge.y });
  await send('mouseReleased', { x: edge.x + 2, y: edge.y });
  const shaky = await eventually(() => firstLine(id), (line) => line.includes('clicked 1'));
  check(`${where}: a click that moves two pixels is a click`, shaky.includes('clicked 1'), shaky);
  await drag(id, [2, 2], [10, 2]);
  const copied = await eventually(clip, (text) => text === 'first row');
  check(`${where}: what is dragged over is copied`, copied === 'first row', js(copied));
  await eventually(() => firstLine(id), (line) => line.includes('selected 9'));
}

try {
  app = await launchApp(root, { MC_CLI_NO_REGISTRY: '1', MC_DETACHED_HIDDEN: '1' });
  page = app;
  await until(`${hasPrompt('tui')} && ${hasPrompt('sh')}`, 'prompts');
  await type('tui', `"${process.execPath}" "${TUI}" "${log}"`);
  await until(`${term('tui')}.modes.mouseTrackingMode === 'any'`, 'the program');
  await sleep(500);

  await worksIn('a new terminal');
  setClip('before');
  await drag('tui', [2, 3], [11, 3], { modifiers: 8 });
  await eventually(clip, (text) => text !== 'before');
  check('Shift and a drag select in the terminal and copy', (clip() ?? '').startsWith('backgroun'), js(clip()));
  check('and the program hears nothing of it', (await firstLine('tui')).includes('selected 9'), await firstLine('tui'));

  const at = await cell('tui', 4, 4);
  await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: 120 });
  check('the wheel reaches the program', await eventually(() => events().some((e) => e.code === 65), Boolean));

  await page.evaluate(`${term('tui')}.clearSelection(), true`);
  setClip('pasted once');
  const before = events().length;
  await click('tui', 5, 4, { button: 'right', buttons: 2 });
  await eventually(() => events().slice(before), (all) => all.some((e) => e.type === 'keys'));
  await sleep(1000);
  const heard = events().slice(before);
  check('the right button pastes once and is not reported', heard.filter((e) => e.type === 'keys' && e.data.includes('pasted once')).length === 1 && !heard.some((e) => e.type === 'mouse' && e.code === 2), heard);

  // A link: asked about on a click, left alone by a drag over it.
  const dialog = `!!document.querySelector('[role=dialog], [role=alertdialog]')`;
  await drag('tui', [4, 5], [16, 5]);
  await sleep(500);
  check('a drag over an address opens nothing', !(await page.evaluate(dialog)));
  await click('tui', 6, 5);
  await eventually(() => page.evaluate(dialog), Boolean);
  check('a click on an address asks before it opens', await page.evaluate(`${dialog} && document.querySelector('[role=dialog], [role=alertdialog]').textContent.includes('example.com/docs')`));
  await key('Escape', 27);
  await until(`!${dialog}`, 'the question closed');

  // 150 percent, and a larger font in the cell.
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1100, height: 700, deviceScaleFactor: 1.5, mobile: false });
  await sleep(1200);
  await worksIn('at 150 percent');
  await page.evaluate(`window.__mc.terminals.setFontSize('tui', 17), true`);
  await sleep(800);
  await worksIn('with a larger font');
  await page.evaluate(`window.__mc.terminals.setFontSize('tui', 13), true`);
  await page.cdp('Emulation.clearDeviceMetricsOverride');
  await sleep(800);

  // Another grid in front and back.
  const show = async (tab) => { await page.evaluate(`window.__mc.useStore.setState((st) => ({ s: { ...st.s, projects: st.s.projects.map((p) => ({ ...p, activeTabId: ${js(tab)} })) } })), true`); await sleep(900); };
  await show('b');
  await until(`${hasPrompt('other')}`, 'the other grid');
  await show('a');
  await worksIn('after another grid was in front');

  // More output than the history of a terminal keeps, then the page anew.
  const reload = async () => {
    await page.evaluate('setTimeout(() => location.reload(), 50), true');
    await sleep(2500);
    await until(`!!${term('tui')} && ${term('tui')}.buffer.active.type === 'alternate'`, 'the terminal after the reload');
    await sleep(1200);
  };
  await page.evaluate(`window.__mc.terminals.post({ t: 'write', id: 'tui', data: 'f' }), true`);
  await until(`${term('tui')}.buffer.active.getLine(0).translateToString(true).includes('redrawn')`, 'the flood');
  await sleep(500);
  await reload();
  await worksIn('after the page loaded anew');

  // The page anew while another grid is in front, and more output than it keeps for a terminal that has not been opened.
  await show('b');
  await page.evaluate('setTimeout(() => location.reload(), 50), true');
  await sleep(2500);
  await until(`!!${term('other')}`, 'the other grid after the reload');
  await page.evaluate(`window.__mc.terminals.post({ t: 'write', id: 'tui', data: 'f' }), true`);
  await sleep(3000);
  await show('a');
  await until(`!!${term('tui')}`, 'the terminal opened late');
  await sleep(1200);
  await worksIn('opened late');

  // Its own window, and back.
  await page.evaluate(`window.__mc.terminals.post({ t: 'write', id: 'tui', data: 'f' }), true`);
  await sleep(1500);
  check('the grid moves to its own window', await page.evaluate(`window.__mc.detach.detachKey('grid:a', 'menu')`));
  let target;
  for (const end = Date.now() + 30000; !target && Date.now() < end; await sleep(250)) target = (await (await fetch(`http://127.0.0.1:${app.debugPort}/json/list`)).json()).find((t) => t.type === 'page' && t.url.includes('detached='));
  const own = await connectPage(app.debugPort, { match: target?.id });
  page = { ...own, cdp: own.send };
  // The hidden window keeps its terminals out of the layout: this one is to behave like one on the screen.
  await page.evaluate(`window.__mc.terminals.setWindowShown(true), true`);
  await until(`${term('tui')}?.buffer.active.type === 'alternate'`, 'the terminal in its own window');
  await sleep(1500);
  await worksIn('in a window of its own');
  own.close();
  page = app;
  const windowId = await app.evaluate(`window.__mc.useStore.getState().s.detachedWindows[0].id`);
  await app.bridge('detachedWindow', { id: windowId, action: 'close' });
  await until(`${term('tui')}?.buffer.active.type === 'alternate'`, 'the terminal back in the main window');
  await sleep(1500);
  await worksIn('back in the main window');

  // ── the shell beside it ──
  await type('sh', 'echo needle-one& echo needle-two');
  await sleep(1500);
  await type('sh', 'echo last words');
  await sleep(1500);
  setClip('before');
  const lines = await page.evaluate(`(() => { const b = ${term('sh')}.buffer.active; return Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)); })()`);
  const row = lines.findIndex((line) => line === 'last words');
  await drag('sh', [0, row], [4, row]);
  await eventually(clip, (text) => text !== 'before');
  check('a selection in a shell is copied when the button is let go', (clip() ?? '').startsWith('last'), js(clip()));
  await page.evaluate(`window.__mc.terminals.setCopyOnSelect(false), true`);
  setClip('before');
  await drag('sh', [0, row], [4, row]);
  await sleep(700);
  check('not with the setting off', clip() === 'before', js(clip()));
  await page.evaluate(`window.__mc.terminals.setCopyOnSelect(true), true`);
  check('the output of the last command is known', (await page.evaluate(`window.__mc.terminals.commands('sh').lastOutput()`)) === 'last words', await page.evaluate(`window.__mc.terminals.commands('sh').lastOutput()`));

  await show('b');
  await page.evaluate(`window.__mc.useStore.setState((st) => ({ ui: { ...st.ui, modal: { kind: 'terminalSearch' } } })), true`);
  await until(`!!document.querySelector('${tid('terminal-search-query')} input')`, 'the search');
  await page.cdp('Input.insertText', { text: 'NEEDLE-two' });
  await until(`document.querySelectorAll('${tid('terminal-search-hit')}').length === 2`, 'the lines found');
  await app.screenshot('term-search.png');
  await key('Enter', 13);
  await until(`!!document.querySelector('${tid('find-widget')}') && !document.querySelector('[role=dialog], [role=alertdialog]')`, 'the find in the cell');
  await sleep(700);
  const there = await page.evaluate(`({ cell: window.__mc.useStore.getState().ui.focusedCellId, field: document.activeElement?.value ?? null })`);
  check('the search in all terminals goes to the cell with the find open', there.cell === 'sh' && there.field === 'NEEDLE-two', there);
  await app.screenshot('term-find.png');
} catch (error) {
  failed++;
  console.log(`FAIL ${error.stack}`);
  await app?.screenshot('term-mouse-failed.png').catch(() => {});
} finally {
  await app?.close();
  removeScratch(root);
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
