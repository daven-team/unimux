// Real-app check of small layout fixes (npm run build:check first), in English on a scratch data dir with a 2x2 grid of shell cells:
// - the snippet drop overlay is a translated element ("Drop to paste") that starts right below the cell header, like the path
//   drop overlay;
// - the AI team panel has a splitter: keys and a mouse drag resize it, the height is saved, it is clamped so the grid keeps
//   200px, a saved height taller than a short window shrinks instead of pushing the grid away (after a reload and when a live
//   tall window shrinks), a drag saves only when it ends, and the separator reports the shown height and the allowed range;
// - the limit rings stay at the bottom of the rail, inside a short window and clear of the tiles, and their card fits it;
// - a long cell hint scrolls inside its box like a long error;
// - a long cell error keeps its "Try again" button inside the cell (the error box is injected into a real cell with the markup
//   of CellView, because a spawn error with a long message cannot be produced without a broken CLI);
// - an error in a narrow cell can be read: the text has the width of the box, the button stands under it; in the low cells of a
//   grid of 4 rows at least one line of the text is left and the button stays inside the box;
// - the sign-in terminal of the auth dialog fits a short window without scrolling the dialog (the dialog markup of AuthModal is
//   injected, because a real sign-in would start a CLI).
// VERIFY_TAG=before only takes screenshots and prints the measurements (for a build of the old code).
import { randomUUID } from 'node:crypto';
import { launchApp, scratchRoot, sleep, writeState } from './ssh-ui-lib.mjs';
import { removeScratch } from './app-env.mjs';
import { tid, tidStart } from './testids.mjs';
import { closeUsageCard, openUsageCard, USAGE_HOVERCARD } from './usage-rings-lib.mjs';

const js = JSON.stringify;
const CELL = `${tidStart('cell-')}[data-cell-id]`;
const PANEL = tid('team-panel');
const SPLITTER = tid('automation-splitter');
const GRID = `${tid('app-main')} > ${tid('workspace-content')}`;

const TAG = process.env.VERIFY_TAG ?? 'after';
const STRICT = TAG !== 'before';
const problems = [];
const expect = (ok, message, data) => { if (!ok) problems.push(`${message} ${data === undefined ? '' : JSON.stringify(data)}`); };

function state(projectPath) {
  const projectId = randomUUID();
  const areas = [0, 1, 2, 3].map((i) => ({ col: i % 2, row: Math.floor(i / 2), colSpan: 1, rowSpan: 1 }));
  const tab = { id: randomUUID(), name: 'Grid', color: '#60a5fa', layout: { cols: 2, rows: 2, areas }, cells: areas.map(() => ({ id: randomUUID(), profileId: 'shell' })) };
  return { version: 1, settings: { language: 'en', agentModeIntroDismissed: true }, sshHosts: [], activeProjectId: projectId,
    projects: [{ id: projectId, name: 'layout-check', path: projectPath, color: '#3b82f6', tabs: [tab], archive: [], activeTabId: tab.id }] };
}

const box = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), h: Math.round(b.height) }; })()`;

const root = scratchRoot('layout');
let app;
try {
  writeState(root, state(`${root}\\project`));
  app = await launchApp(root);
  const size = async (width, height) => {
    await app.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
  };
  await app.until(`document.querySelectorAll(${js(`${CELL} ${tidStart('cell-head-')}`)}).length === 4`, 'grid');

  // V1 + V2: the snippet overlay (a synthetic dragover with the snippet type) and the path overlay.
  await size(900, 560);
  const dragOver = (mime) => app.evaluate(`(() => {
    const cell = document.querySelector(${js(CELL)});
    const dt = new DataTransfer(); dt.setData(${JSON.stringify(mime)}, 'x');
    cell.querySelector(${js(tidStart('cell-body-'))}).dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return true; })()`);
  const dragLeave = () => app.evaluate(`(() => { document.querySelector(${js(CELL)}).dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget: document.body })); return true; })()`);
  await dragOver('application/x-mc-snippet');
  await sleep(300);
  const snippet = await app.evaluate(`(() => {
    const cell = document.querySelector(${js(CELL)});
    const head = cell.querySelector(${js(tidStart('cell-head-'))}).getBoundingClientRect();
    const el = cell.querySelector(${js(tid('cell-snippet-drop'))});
    const after = getComputedStyle(cell, '::after').content;
    return { head: Math.round(head.bottom), top: el ? Math.round(el.getBoundingClientRect().top) : null, text: el?.textContent ?? null, cssContent: after };
  })()`);
  await app.screenshot(`097-snippet-drop-${TAG}.png`);
  console.log('snippet overlay', JSON.stringify(snippet));
  expect(snippet.text === 'Drop to paste', 'the snippet overlay is not in English', snippet);
  expect(snippet.top === snippet.head, 'the snippet overlay does not start at the header bottom', snippet);
  expect(snippet.cssContent === 'none' || snippet.cssContent === 'normal', 'a CSS content string is still drawn', snippet);
  await dragLeave();
  await dragOver('application/x-ajz-path');
  await sleep(300);
  const path = await app.evaluate(`(() => {
    const cell = document.querySelector(${js(CELL)});
    const el = cell.querySelector(${js(tid('cell-path-drop'))});
    return { head: Math.round(cell.querySelector(${js(tidStart('cell-head-'))}).getBoundingClientRect().bottom), top: el ? Math.round(el.getBoundingClientRect().top) : null };
  })()`);
  console.log('path overlay', JSON.stringify(path));
  expect(path.top === path.head, 'the path overlay does not start at the header bottom', path);
  await dragLeave();

  // V3: a saved height taller than a short window shrinks; the grid keeps 200px.
  await app.evaluate(`localStorage.setItem('mc-automation-height-v1', '1000'), true`);
  await app.evaluate('location.reload(), true');
  await sleep(1500);
  await app.until(`document.querySelectorAll(${js(`${CELL} ${tidStart('cell-head-')}`)}).length === 4`, 'grid after reload');
  await app.click(tid('team-toggle'));
  await app.until(`!!document.querySelector(${js(PANEL)})`, 'AI team panel');
  await sleep(500);
  const short = await app.evaluate(`({ grid: ${box(GRID)}, panel: ${box(PANEL)}, main: ${box(tid('app-main'))} })`);
  await app.screenshot(`097-team-short-${TAG}.png`);
  console.log('short window, saved 1000', JSON.stringify(short));
  expect(short.grid.h >= 199, 'the grid has less than 200px in a short window', short);
  expect(short.panel.h >= 139, 'the AI team panel is below 140px', short);
  expect(short.panel.bottom <= short.main.bottom + 1, 'the AI team panel runs out of the window', short);

  // Tall window: the saved height applies; keys, drag and clamping.
  await app.evaluate(`localStorage.setItem('mc-automation-height-v1', '400'), true`);
  await app.evaluate('location.reload(), true');
  await sleep(1500);
  await size(900, 1000);
  await app.until(`document.querySelectorAll(${js(`${CELL} ${tidStart('cell-head-')}`)}).length === 4`, 'grid after reload');
  await app.click(tid('team-toggle'));
  await app.until(`!!document.querySelector(${js(PANEL)})`, 'AI team panel');
  await sleep(500);
  const tall = await app.evaluate(box(PANEL));
  console.log('tall window, saved 400', JSON.stringify(tall));
  expect(tall.h === 400, 'the saved height is not used in a tall window', tall);
  const hasSplitter = await app.evaluate(`!!document.querySelector(${js(`${SPLITTER}[role=separator]`)})`);
  expect(hasSplitter, 'no splitter');
  if (hasSplitter) {
    await app.evaluate(`document.querySelector(${js(SPLITTER)}).focus(), true`);
    await app.press('ArrowUp');
    await sleep(300);
    const afterKey = await app.evaluate(`({ h: Math.round(document.querySelector(${js(PANEL)}).getBoundingClientRect().height), saved: localStorage.getItem('mc-automation-height-v1') })`);
    console.log('after ArrowUp', JSON.stringify(afterKey));
    expect(afterKey.h === 424 && afterKey.saved === '424', 'ArrowUp did not grow and save the panel by 24px', afterKey);
    await app.press('ArrowDown');
    await sleep(300);
    const afterDown = await app.evaluate(`({ h: Math.round(document.querySelector(${js(PANEL)}).getBoundingClientRect().height), saved: localStorage.getItem('mc-automation-height-v1') })`);
    console.log('after ArrowDown', JSON.stringify(afterDown));
    expect(afterDown.h === 400 && afterDown.saved === '400', 'ArrowDown did not shrink and save the panel by 24px', afterDown);
    const s = await app.evaluate(box(SPLITTER));
    const x = Math.round((s.left + s.right) / 2), y = Math.round((s.top + s.bottom) / 2);
    const mouse = (type, yy) => app.cdp('Input.dispatchMouseEvent', { type, x, y: yy, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', y);
    for (let i = 1; i <= 5; i++) { await mouse('mouseMoved', y - i * 20); await sleep(30); }
    const midDrag = await app.evaluate(`({ h: Math.round(document.querySelector(${js(PANEL)}).getBoundingClientRect().height), saved: localStorage.getItem('mc-automation-height-v1') })`);
    console.log('during the drag', JSON.stringify(midDrag));
    expect(midDrag.h === 500 && midDrag.saved === '400', 'the drag does not resize live, or saves before it ends', midDrag);
    await mouse('mouseReleased', y - 100);
    await sleep(400);
    const afterDrag = await app.evaluate(`({ h: Math.round(document.querySelector(${js(PANEL)}).getBoundingClientRect().height), saved: localStorage.getItem('mc-automation-height-v1') })`);
    console.log('after a 100px drag up', JSON.stringify(afterDrag));
    expect(Math.abs(afterDrag.h - 500) <= 1 && afterDrag.saved === String(afterDrag.h), 'the drag did not resize and save the panel', afterDrag);
    await mouse('mousePressed', y - 100);
    for (let i = 1; i <= 10; i++) { await mouse('mouseMoved', y - 100 - i * 100); await sleep(30); }
    await mouse('mouseReleased', 5);
    await sleep(400);
    const clamped = await app.evaluate(`({ grid: ${box(GRID)}, panel: ${box(PANEL)}, saved: localStorage.getItem('mc-automation-height-v1') })`);
    console.log('after a drag to the top', JSON.stringify(clamped));
    expect(Math.abs(clamped.grid.h - 200) <= 1, 'the drag is not clamped at a 200px grid', clamped);
    await app.screenshot(`097-team-clamped-${TAG}.png`);
    await app.press('ArrowUp');
    await sleep(200);
    await app.evaluate(`document.querySelector(${js(SPLITTER)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })), true`);
    await sleep(300);
    const min = await app.evaluate(box(PANEL));
    expect(min.h === 140, 'Home does not shrink the panel to 140px', min);

    // A live tall window with a big panel shrinks to 900x560 with the panel open (the Git panel bug scenario).
    await app.evaluate(`document.querySelector(${js(SPLITTER)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })), true`);
    await sleep(300);
    const big = await app.evaluate(`({ panel: ${box(PANEL)}, saved: localStorage.getItem('mc-automation-height-v1') })`);
    console.log('End in the tall window', JSON.stringify(big));
    await size(900, 560);
    await sleep(300);
    const shrunk = await app.evaluate(`(() => {
      const s = document.querySelector(${js(SPLITTER)});
      return { grid: ${box(GRID)}, panel: ${box(PANEL)}, main: ${box(tid('app-main'))}, saved: localStorage.getItem('mc-automation-height-v1'),
        ariaNow: Number(s.getAttribute('aria-valuenow')), ariaMin: Number(s.getAttribute('aria-valuemin')), ariaMax: Number(s.getAttribute('aria-valuemax')) };
    })()`);
    await app.screenshot(`097-team-live-shrink-${TAG}.png`);
    console.log('live shrink to 900x560', JSON.stringify(shrunk));
    expect(shrunk.grid.h >= 199, 'the grid has less than 200px after a live shrink', shrunk);
    expect(shrunk.panel.h >= 139, 'the AI team panel is below 140px after a live shrink', shrunk);
    expect(shrunk.panel.bottom <= shrunk.main.bottom + 1, 'the AI team panel runs out of the main area after a live shrink', shrunk);
    expect(shrunk.ariaNow === shrunk.panel.h, 'aria-valuenow is not the shown height', shrunk);
    expect(shrunk.ariaMin === 140 && Math.abs(shrunk.ariaMax - (shrunk.grid.h + shrunk.panel.h - 200)) <= 1, 'aria-valuemin/max do not match the room', shrunk);
    await size(900, 1000);
  }
  await app.click(tid('team-toggle'));
  await sleep(300);

  // V9: the limit rings in a short window (limits a session would report stand in for accounts) and their card, scrolling inside.
  if (STRICT) {
    await size(900, 560);
    await app.evaluate(`(() => { const at = Math.floor(Date.now() / 1000) + 3600;
      window.__mc.setProviderLimits('claude', Array.from({ length: 30 }, (_, i) => ({ kind: 'daily', label: 'Limit ' + i, usedPercent: 40, resetsAt: at }))); return true; })()`);
    await openUsageCard(app, 'claude');
    const usage = await app.evaluate(`(() => {
      const box = (selector) => { const b = document.querySelector(selector)?.getBoundingClientRect(); return b && { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
      return { rings: box(${js(tid('rail-usage'))}), more: box(${js(tid('rail-more'))}), card: box(${js(USAGE_HOVERCARD)}), vw: innerWidth, vh: innerHeight };
    })()`);
    console.log('limit rings', JSON.stringify(usage));
    expect(usage.rings && usage.rings.bottom <= usage.vh && usage.rings.top >= usage.more.bottom, 'the limit rings leave the window or cover the tiles', usage);
    expect(usage.card && usage.card.top >= 0 && usage.card.bottom <= usage.vh && usage.card.right <= usage.vw, 'the limits card leaves the window', usage);
    await closeUsageCard(app);
    await app.evaluate(`window.__mc.setProviderLimits('claude', []), true`);
  }

  // V7: a long hint (same markup as CellView's mouse flood hint) scrolls and keeps its button visible.
  const hint = await app.evaluate(`(() => {
    const cell = document.querySelectorAll(${js(CELL)})[2];
    const div = document.createElement('div');
    div.className = 'cell-hint';
    div.innerHTML = '<span class="cell-note-text"></span><button type="button" class="ui-button ui-button--secondary ui-button--sm"><span class="ui-button__label">Close</span></button>';
    div.firstChild.textContent = Array.from({ length: 30 }, () => 'The terminal sent mouse events to the shell - the mode was reset.').join(' ');
    const layer = document.createElement('div');
    layer.className = 'cell-notes';
    layer.appendChild(div);
    cell.querySelector(${js(tidStart('cell-body-'))}).parentElement.appendChild(layer);
    const c = cell.getBoundingClientRect(), h = cell.querySelector(${js(tidStart('cell-head-'))}).getBoundingClientRect(), b = div.querySelector('button').getBoundingClientRect(), e = div.getBoundingClientRect(), g = div.firstChild;
    const r = { cell: [Math.round(c.top), Math.round(c.bottom)], head: Math.round(h.bottom), box: [Math.round(e.top), Math.round(e.bottom)], button: [Math.round(b.top), Math.round(b.bottom)], textScrolls: g.scrollHeight > g.clientHeight, textInside: g.getBoundingClientRect().bottom <= e.bottom + 1 };
    layer.remove();
    return r;
  })()`);
  console.log('long cell hint', JSON.stringify(hint));
  expect(hint.box[0] >= hint.head && hint.box[1] <= hint.cell[1], 'the hint box leaves the cell body', hint);
  expect(hint.button[0] >= hint.box[0] && hint.button[1] <= hint.box[1], 'the hint button is not visible', hint);
  expect(hint.textScrolls && hint.textInside, 'the long hint does not scroll inside its box', hint);

  // V7: a long error in a small cell (injected with the markup of CellView) keeps its button inside the cell.
  await size(900, 560);
  const error = await app.evaluate(`(() => {
    const cell = document.querySelectorAll(${js(CELL)})[3];
    const div = document.createElement('div');
    div.className = 'cell-error';
    div.dataset.testid = 'cell-error';
    div.innerHTML = '<span class="cell-note-text"></span><button type="button" class="ui-button ui-button--secondary ui-button--sm"><span class="ui-button__label">Try again</span></button>';
    div.firstChild.textContent = Array.from({ length: 30 }, (_, i) => 'spawn failed: the command could not be started in C:\\\\some\\\\very\\\\long\\\\path\\\\number-' + i).join(' ');
    const layer = document.createElement('div');
    layer.className = 'cell-notes';
    layer.appendChild(div);
    cell.querySelector(${js(tidStart('cell-body-'))}).parentElement.appendChild(layer);
    const c = cell.getBoundingClientRect(), h = cell.querySelector(${js(tidStart('cell-head-'))}).getBoundingClientRect(), b = div.querySelector('button').getBoundingClientRect(), e = div.getBoundingClientRect(), g = div.firstChild;
    return { cell: [Math.round(c.top), Math.round(c.bottom)], head: Math.round(h.bottom), box: [Math.round(e.top), Math.round(e.bottom)], button: [Math.round(b.top), Math.round(b.bottom)], textScrolls: g.scrollHeight > g.clientHeight };
  })()`);
  await app.screenshot(`097-cell-error-${TAG}.png`);
  console.log('long cell error', JSON.stringify(error));
  expect(error.box[0] >= error.head && error.box[1] <= error.cell[1], 'the error box leaves the cell body', error);
  expect(error.button[0] >= error.box[0] && error.button[1] <= error.box[1], 'the Try again button is not visible', error);
  expect(error.textScrolls, 'the long text does not scroll inside the box', error);
  await app.evaluate(`document.querySelectorAll(${js(tid('cell-error'))}).forEach((e) => e.parentElement.remove()), true`);

  // An error and a hint in the narrow cells of a small window, with the longest button text (Polish).
  const note = (index, kind) => app.evaluate(`(() => {
    const cell = document.querySelectorAll(${js(CELL)})[${index}];
    const layer = document.createElement('div');
    layer.className = 'cell-notes';
    layer.innerHTML = '<div class="${kind}"><span class="cell-note-text">Folder nie istnieje: C:\\\\Users\\\\someone\\\\Projects\\\\gone</span><button type="button" class="ui-button ui-button--secondary ui-button--sm"><span class="ui-button__label">Spr\u00f3buj ponownie</span></button></div>';
    cell.querySelector(${js(tidStart('cell-body-'))}).parentElement.appendChild(layer);
    const div = layer.firstChild, text = div.firstChild;
    const c = cell.getBoundingClientRect(), e = div.getBoundingClientRect(), t = text.getBoundingClientRect(), b = div.lastChild.getBoundingClientRect(), h = cell.querySelector(${js(tidStart('cell-head-'))}).getBoundingClientRect();
    const r = { cell: [Math.round(c.width), Math.round(c.height)], text: [Math.round(t.width), text.clientHeight], hidden: text.scrollHeight - text.clientHeight,
      under: b.top >= t.bottom, buttonInside: b.left >= e.left && b.right <= e.right && b.top >= e.top && b.bottom <= e.bottom, boxInside: e.top >= h.bottom && e.bottom <= c.bottom };
    layer.remove();
    return r;
  })()`);
  for (const [width, height] of [[800, 500], [900, 560]]) {
    await size(width, height);
    for (const kind of ['cell-error', 'cell-hint']) {
      const narrow = await note(3, kind);
      console.log(`narrow ${kind} at ${width}x${height}`, JSON.stringify(narrow));
      expect(narrow.buttonInside && narrow.boxInside, `the button leaves the narrow ${kind}`, narrow);
      expect(narrow.text[0] >= 80 && narrow.under && narrow.hidden <= 0, `the narrow ${kind} cannot be read`, narrow);
    }
  }

  // The same in the low cells of a grid of 4 rows: the first row has two or three cells, the other cells take the rest.
  const setLayout = (layout) => app.evaluate(`window.__mc.useStore.setState((st) => ({ s: { ...st.s, projects: st.s.projects.map((p) => ({ ...p, tabs: p.tabs.map((t) => ({ ...t, layout: ${js(layout)} })) })) } })), true`);
  const before = await app.evaluate('window.__mc.useStore.getState().s.projects[0].tabs[0].layout');
  const area = (col, row, colSpan, rowSpan) => ({ col, row, colSpan, rowSpan });
  for (const layout of [
    { cols: 2, rows: 4, areas: [area(0, 0, 1, 1), area(1, 0, 1, 1), area(0, 1, 1, 3), area(1, 1, 1, 3)] },
    { cols: 3, rows: 4, areas: [area(0, 0, 1, 1), area(1, 0, 1, 1), area(2, 0, 1, 1), area(0, 1, 3, 3)] },
  ]) {
    await setLayout(layout);
    for (const [width, height] of [[800, 500], [900, 560]]) {
      await size(width, height);
      for (const kind of ['cell-error', 'cell-hint']) {
        const low = await note(0, kind);
        console.log(`low ${kind}, ${layout.cols} columns at ${width}x${height}`, JSON.stringify(low));
        expect(low.cell[1] < 125, 'the cell of the 4-row grid is not low', low);
        expect(low.buttonInside && low.boxInside, `the button leaves the low ${kind}`, low);
        expect(low.text[0] >= 60 && low.text[1] >= 16, `the low ${kind} cannot be read`, low);
      }
    }
  }
  await setLayout(before);

  // V8: the auth dialog (injected with the markup of AuthModal and its open details) in a 500px-high window.
  await size(900, 500);
  const auth = await app.evaluate(`(() => {
    const host = document.createElement('div');
    host.className = 'ui-dialog-scrim';
    host.innerHTML = '<div class="ui-dialog ui-dialog--lg auth-dialog" data-testid="dialog-auth"><div class="ui-dialog__header"><h2 class="ui-dialog__title" data-testid="dialog-auth-title">Sign in</h2></div><div class="ui-dialog__body" data-testid="dialog-auth-body"><div class="command-head"><div class="command-head-text"><strong>Finish signing in in your browser</strong></div></div><div class="command-bar"></div><p class="auth-note">This window closes by itself when the sign-in succeeds.</p><div class="command-details is-open"><button class="ui-button ui-button--link ui-button--sm command-details-toggle">Hide details</button><div class="command-details-body"><div class="auth-terminal" data-testid="auth-terminal"></div><p class="command-small">Shift+Tab leaves the terminal.</p></div></div></div><div class="ui-dialog__footer" data-testid="dialog-auth-foot"><button class="ui-button">Cancel</button></div></div>';
    document.body.appendChild(host);
    const m = host.querySelector(${js(tid('dialog-auth'))}), t = host.querySelector(${js(tid('auth-terminal'))}).getBoundingClientRect(), f = host.querySelector(${js(tid('dialog-auth-foot'))}).getBoundingClientRect(), mb = m.getBoundingClientRect(), body = host.querySelector(${js(tid('dialog-auth-body'))});
    return { modal: [Math.round(mb.top), Math.round(mb.bottom)], terminal: Math.round(t.height), terminalBottom: Math.round(t.bottom), foot: [Math.round(f.top), Math.round(f.bottom)], overflow: Math.max(m.scrollHeight - m.clientHeight, body.scrollHeight - body.clientHeight) };
  })()`);
  await app.screenshot(`097-auth-short-${TAG}.png`);
  console.log('auth dialog at 500px', JSON.stringify(auth));
  expect(auth.overflow <= 0 && auth.foot[1] <= auth.modal[1] + 1, 'the auth dialog overflows in a 500px window', auth);
  expect(auth.terminal >= 96, 'the sign-in terminal is too small', auth);
  await app.evaluate(`document.querySelectorAll(${js(tid('dialog-auth'))}).forEach((e) => { if (e.querySelector(${js(tid('dialog-auth-title'))})?.textContent === 'Sign in') e.parentElement.remove(); }), true`);
  await size(900, 1000);
  const authTall = await app.evaluate(`(() => {
    const host = document.createElement('div'); host.className = 'ui-dialog-scrim';
    host.innerHTML = '<div class="ui-dialog ui-dialog--lg auth-dialog" data-testid="dialog-auth"><div class="ui-dialog__header"><h2 class="ui-dialog__title" data-testid="dialog-auth-title">Sign in</h2></div><div class="ui-dialog__body" data-testid="dialog-auth-body"><div class="command-details is-open"><div class="command-details-body"><div class="auth-terminal" data-testid="auth-terminal"></div></div></div></div><div class="ui-dialog__footer" data-testid="dialog-auth-foot"><button class="ui-button">Cancel</button></div></div>';
    document.body.appendChild(host);
    const h = Math.round(host.querySelector(${js(tid('auth-terminal'))}).getBoundingClientRect().height); host.remove(); return h; })()`);
  console.log('auth terminal at 1000px', authTall);
  expect(authTall === 300, 'the sign-in terminal is not 300px in a tall window', authTall);
} finally {
  if (app) await app.close();
  removeScratch(root);
}
if (problems.length) {
  console.log(`${STRICT ? 'FAIL' : 'differences (before)'}:\n- ${problems.join('\n- ')}`);
  if (STRICT) process.exit(1);
} else console.log('OK');
