// Real-app check of 1.2.8's file drops (npm run build:check first), on a scratch project and data dir: a Files-tree file dragged
// over the grid shows the zone at the grid's right edge on top of the terminals, dropping it there opens the file beside the
// grid, a drop on the tab strip opens a tab, and a point left of the zone still belongs to a cell. The drags are synthetic
// DragEvents dispatched at document.elementFromPoint, so the stacking of the zone over the terminal canvases is what is checked.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { launchApp, scratchRoot, sleep, writeState } from './ssh-ui-lib.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const ZONE = tid('file-drop-zone');
const CELL = `${tidStart('cell-')}[data-cell-id]`;
const WORKSPACE = tid('terminal-workspace');

const root = scratchRoot('filedrop');
const project = join(root, 'project');
mkdirSync(project, { recursive: true });
writeFileSync(join(project, 'notes.md'), '# Dropped beside the grid\n\nhello\n');
writeFileSync(join(project, 'other.md'), '# Dropped on the strip\n');
const projectId = randomUUID();
const tab = { id: randomUUID(), name: 'Grid', color: '#60a5fa', layout: { cols: 2, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }, { col: 1, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: randomUUID(), profileId: 'shell' }, { id: randomUUID(), profileId: 'shell' }] };
const state = { version: 1, settings: { language: 'en' }, activeProjectId: projectId,
  projects: [{ id: projectId, name: 'drop-check', path: project, color: '#3b82f6', tabs: [tab], archive: [], activeTabId: tab.id }] };

const payload = (rel) => JSON.stringify({ v: 1, items: [{ kind: 'file', projectId, relPath: rel }] });
// A drag in two steps, like a real one (React draws the zone after the first event): `dragStart` fires dragenter + dragover at
// the point, `dragOn` (a moment later) fires dragover again on what is under the point now, optionally the drop, and says what
// that was. The DataTransfer is kept on window between the two.
const dragStart = (x, y, data) => `(() => {
  const dt = window.__dt = new DataTransfer(); dt.setData('application/x-ajz-path', ${JSON.stringify(data)});
  const el = document.elementFromPoint(${x}, ${y});
  for (const type of ['dragenter', 'dragover']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: ${x}, clientY: ${y}, dataTransfer: dt }));
  return true;
})()`;
const dragOn = (x, y, drop) => `(() => {
  const fire = (type, el) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: ${x}, clientY: ${y}, dataTransfer: window.__dt }));
  const el = document.elementFromPoint(${x}, ${y}); fire('dragenter', el); fire('dragover', el);
  const under = el.closest(${js(ZONE)}) ? 'zone' : el.closest(${js(CELL)}) ? 'cell' : el.closest(${js(tid('workspace-tabs'))}) ? 'strip' : String(el.className || el.tagName);
  if (${drop}) fire('drop', el);
  return under;
})()`;
async function dragAt(x, y, data, drop) {
  await app.evaluate(dragStart(x, y, data));
  await sleep(150);
  return app.evaluate(dragOn(x, y, drop));
}

let app;
let failed = false;
const check = (ok, text) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${text}`); if (!ok) failed = true; };
try {
  writeState(root, state);
  app = await launchApp(root);
  await app.until(`document.querySelectorAll(${js(CELL)}).length === 2 && !!document.querySelector(${js(WORKSPACE)})`, 'grid with two cells');
  await sleep(1500);
  const box = await app.evaluate(`(() => { const b = document.querySelector(${js(WORKSPACE)}).getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; })()`);
  const y = Math.round((box.t + box.b) / 2);

  // Hover only: the zone appears at the right edge, and the left half is still a cell.
  const rightUnder = await dragAt(Math.round(box.r - 20), y, payload('notes.md'), false);
  check(rightUnder === 'zone', `a file dragged near the grid's right edge is over the zone (got ${rightUnder})`);
  const leftUnder = await app.evaluate(`(() => { const el = document.elementFromPoint(${Math.round(box.l + 40)}, ${y}); return el.closest(${js(ZONE)}) ? 'zone' : el.closest(${js(CELL)}) ? 'cell' : el.className; })()`);
  check(leftUnder === 'cell', `left of the zone the drop still goes to a cell (got ${leftUnder})`);
  await sleep(900);
  check(await app.evaluate(`!document.querySelector(${js(ZONE)})`), 'the zone goes away when the drag stops moving');

  // Drop on the zone: the file opens beside the grid (the grid stays visible next to it).
  await dragAt(Math.round(box.r - 20), y, payload('notes.md'), true);
  await app.until(`document.body.innerText.includes('Dropped beside the grid')`, 'notes.md shown');
  const besides = await app.evaluate(`(() => { const w = document.querySelector(${js(WORKSPACE)}); return !!w && getComputedStyle(w).display !== 'none' && w.getBoundingClientRect().width > 0; })()`);
  check(besides, 'a drop on the zone opens the file beside the grid, the grid stays on screen');

  // Drop on the tab strip: a tab for other.md.
  const strip = await app.evaluate(`(() => { const b = document.querySelector(${js(tid('workspace-tabs'))}).getBoundingClientRect(); return { x: Math.round(b.right - 40), y: Math.round((b.top + b.bottom) / 2) }; })()`);
  const stripUnder = await dragAt(strip.x, strip.y, payload('other.md'), true);
  check(stripUnder === 'strip', `the drop point on the strip is the strip (got ${stripUnder})`);
  await app.until(`[...document.querySelectorAll('[data-workspace-id]')].some((t) => t.textContent.includes('other.md'))`, 'other.md tab');
  check(true, 'a drop on the tab strip opens the file as a tab');
} catch (error) {
  failed = true;
  console.log(`FAIL ${error.message}`);
} finally {
  await app?.close?.();
}
if (failed) process.exit(1);
