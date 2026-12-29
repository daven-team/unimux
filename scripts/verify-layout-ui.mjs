// Real-app check of small layout fixes (npm run build:check first), in English on a scratch data dir with a 2x2 grid of shell cells:
// - the snippet drop overlay is a translated element ("Drop to paste") that starts right below the cell header, like the path
//   drop overlay;
// - the limit rings stay at the bottom of the rail, inside a short window and clear of the tiles, and their card fits it;
// - a long cell hint scrolls inside its box like a long error;
// - a long cell error keeps its "Try again" button inside the cell (the words are put into the store of the app, because a spawn
//   error with a long message cannot be produced without a broken CLI; the cell draws them itself);
// - an error in a narrow cell can be read: the text has the width of the box, the button stands under it; in the low cells of a
//   grid of 4 rows all of it or three whole lines are in sight and the button, with its name, stays beside them, down to the lowest cell;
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

  /** The words of a hint or an error in the cell `index`, drawn by the cell itself; '' takes them away. The button gets its longest name (Polish). */
  const TEXT = { 'cell-notice': 'cellNotices', 'cell-error': 'cellErrors' };
  const say = async (index, kind, words) => {
    await app.evaluate(`(() => { const { ui } = window.__mc.useStore.getState(), id = document.querySelectorAll(${js(CELL)})[${index}].dataset.cellId;
      const { [id]: _, ...rest } = ui[${js(TEXT[kind])}];
      window.__mc.useStore.setState({ ui: { ...ui, [${js(TEXT[kind])}]: ${js(words)} ? { ...rest, [id]: ${js(words)} } : rest } }); return true; })()`);
    await app.until(`!!document.querySelectorAll(${js(CELL)})[${index}].querySelector(${js(tid(kind))}) === ${!!words}`, `${kind} ${words ? 'drawn' : 'gone'}`, 5000);
  };
  const measure = (index, kind) => app.evaluate(`(() => {
    const cell = document.querySelectorAll(${js(CELL)})[${index}], div = cell.querySelector(${js(tid(kind))}), text = div.querySelector(${js(tid('cell-note-text'))});
    for (const label of div.querySelectorAll('button:not([aria-label]) > span')) label.textContent = 'Spr\u00f3buj ponownie';
    const buttons = [...div.querySelectorAll('button')].filter((b) => b.getClientRects().length);
    const c = cell.getBoundingClientRect(), h = cell.querySelector(${js(tidStart('cell-head-'))}).getBoundingClientRect(), e = div.getBoundingClientRect(), t = text.getBoundingClientRect(), b = buttons[0].getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(text);
    const lines = [...new Set([...range.getClientRects()].filter((l) => l.top >= Math.max(t.top, e.top) - 1 && l.bottom <= Math.min(t.bottom, e.bottom) + 1).map((l) => Math.round(l.top)))].length;
    const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return { cell: [Math.round(c.width), Math.round(c.height)], text: [Math.round(t.width), text.clientHeight], lines, hidden: text.scrollHeight - text.clientHeight, boxScrolls: div.scrollHeight - div.clientHeight,
      under: b.top >= t.bottom, beside: b.left >= t.right, button: [Math.round(b.width), Math.round(b.height)], buttons: buttons.length, name: (buttons[0].getAttribute('aria-label') ?? buttons[0].textContent).length > 0,
      buttonInside: b.left >= e.left && b.right <= e.right && b.top >= e.top && b.bottom <= e.bottom && buttons[0].contains(at), boxInside: e.top >= h.bottom && e.bottom <= c.bottom };
  })()`);

  // V7: a long hint and a long error in a small cell scroll inside their box and keep the button inside it.
  await size(900, 560);
  for (const [kind, index, words] of [
    ['cell-notice', 2, Array.from({ length: 30 }, () => 'The terminal sent mouse events to the shell - the mode was reset.').join(' ')],
    ['cell-error', 3, Array.from({ length: 30 }, (_, i) => `spawn failed: the command could not be started in C:\\some\\very\\long\\path\\number-${i}`).join(' ')],
  ]) {
    await say(index, kind, words);
    const long = await measure(index, kind);
    await app.screenshot(`097-${kind}-${TAG}.png`);
    console.log(`long ${kind}`, js(long));
    expect(long.boxInside, `the long ${kind} leaves the cell body`, long);
    expect(long.buttonInside && long.buttons === 1, `the button of the long ${kind} is not visible`, long);
    expect(long.hidden > 0 && long.boxScrolls <= 0, `the long ${kind} does not scroll inside its box`, long);
    await say(index, kind, '');
  }

  // An error and a hint in the narrow cells of a small window, with the longest button text (Polish).
  const GONE = 'Folder nie istnieje: C:\\Users\\someone\\Projects\\gone';
  const note = async (index, kind) => {
    await say(index, kind, GONE);
    const r = await measure(index, kind);
    await say(index, kind, '');
    return r;
  };
  for (const [width, height] of [[800, 500], [900, 560]]) {
    await size(width, height);
    for (const kind of ['cell-error', 'cell-notice']) {
      const narrow = await note(3, kind);
      console.log(`narrow ${kind} at ${width}x${height}`, js(narrow));
      expect(narrow.buttonInside && narrow.boxInside && narrow.buttons === 1, `the button leaves the narrow ${kind}`, narrow);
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
      for (const kind of ['cell-error', 'cell-notice']) {
        await say(0, kind, GONE);
        const low = await measure(0, kind);
        if (kind === 'cell-error') await app.screenshot(`097-low-${layout.cols}x4-${width}-${TAG}.png`);
        if (kind === 'cell-notice') {
          // The icon does what the button does.
          await app.evaluate(`[...document.querySelectorAll(${js(CELL)})[0].querySelectorAll(${js(`${tid(kind)} button`)})].find((b) => b.getClientRects().length).click()`);
          await app.until(`!document.querySelector(${js(tid(kind))})`, 'the notice closed by its button', 5000);
        } else await say(0, kind, '');
        console.log(`low ${kind}, ${layout.cols} columns at ${width}x${height}`, js(low));
        expect(low.cell[1] < 125, 'the cell of the 4-row grid is not low', low);
        expect(low.buttonInside && low.boxInside && low.buttons === 1 && low.name, `the button leaves the low ${kind}`, low);
        expect(low.text[0] >= 60 && (low.lines >= 3 || low.hidden <= 0) && low.boxScrolls <= 0, `the low ${kind} cannot be read`, low);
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
