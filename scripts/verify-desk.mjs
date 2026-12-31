// The dock with real chats in the real app (Windows), as the user meets it: when it comes, who sits on it, what it does behind a
// window, its menus, and where it goes when it is pulled. The app runs on a Win32 desktop of its own (own-desktop.mjs), so
// nothing shows up, clicks or takes the keyboard where somebody works. The windows themselves: verify-desk-base.mjs.
//
//   npm run build:check
//   node scripts/verify-desk.mjs [dock]
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seedThread } from './chat-seed.mjs';
import { DeskRun, middle, shot, until } from './desk-app.mjs';
import { sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const WM = { move: 0x200, down: 0x201, up: 0x202 };
const CHATS = ['chat-claude', 'chat-codex'];
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };
const seat = (n) => middle('[data-testid="desk-seat"]', n);

/** Two agents the user has written with; `isCut`: the app went away in the middle of an answer of the second one. */
function seedChats(run, isCut) {
  const { dataDir, projectId, project: cwd } = run.seed;
  const at = Date.now() - 60000;
  seedThread(dataDir, { threadId: 'chat-claude', projectId, cwd, items: 2, title: 'First', updatedAt: at });
  seedThread(dataDir, { threadId: 'chat-codex', projectId, cwd, provider: 'codex', items: 2, title: 'Second', updatedAt: at + 1000 });
  const file = join(dataDir, 'chat', 'threads.json');
  const index = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(index.threads.find(({ id }) => id === 'chat-codex'), { unread: 1 });
  writeFileSync(file, js(index));
  const open = { seq: 9, at: at + 2000, event: { type: 'turnStarted', turnId: 'cut', origin: 'user' } };
  if (isCut) appendFileSync(join(dataDir, 'chat', 'threads', 'chat-codex.jsonl'), `${js(open)}\n`);
}

const chosen = (run) => run.page.evaluate('window.mc.behaviour.get()');
const seatsOf = (page) => page.evaluate(`[...document.querySelectorAll('[data-testid="desk-seat"]')].map((node) => node.ariaLabel)`);
const textOf = (page) => page.evaluate('document.body.innerText.trim()');
const modeOf = (page) => page.evaluate('document.body?.dataset.mode ?? null');

/** Where a pointer finds the dock, along the middle of its height, in pixels from the edge of the screen. */
async function depth(run, dock) {
  const [x, y, width, height] = dock.rect;
  for (let from = width; from > 0; from -= 2) if (await run.desktop.ask('hit', x + width - from, y + Math.round(height / 2)) === dock.window) return from;
  return 0;
}

async function firstTime(run) {
  seedChats(run, false);
  await run.start({ sees: null });
  const { dock } = await run.look((l) => l.dock?.visible, 45000);
  expect(dock?.visible, 'it is there from the first start on, also beside the window the user works in');
  const page = await run.pageOf('desk-dock.html');
  await waitFor(page, `!!document.querySelector('[data-testid="desk-hide"]')`, 5000, 'the note beside the dock');
  await shot(page, 'dock-first.png');
  expect((await seatsOf(page)).length === 2, `with a seat for everybody the user wrote with (${js(await seatsOf(page))})`);
  expect(await until(() => page.evaluate('document.getElementById("note").hidden'), Boolean, 9000) === true, 'the note goes by itself');
  expect((await chosen(run)).dockNoticeSeen === true, 'and does not come again');
  await shot(page, 'dock-rest.png');
  await run.aside();
  await run.desk({ sky: { top: true } });
  await run.desktop.ask('come');
  await sleep(500);
  return page;
}

/** Its own tooltip lies beside the dock, inside of the window, and the pointer finds the program behind once it is gone. */
async function named(run, page) {
  const { dock } = await run.desk({ look: true });
  const [left, top] = dock.rect;
  await page.evaluate(`document.querySelector('[data-testid="desk-seat"]').dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))`);
  const tip = await until(() => page.evaluate(`(() => { const t = document.getElementById('tip'); const r = t.getBoundingClientRect(); return { text: t.textContent, isThere: !t.hidden, box: [r.left, r.top, r.right, r.bottom], panel: document.getElementById('view').getBoundingClientRect().left, isCut: t.scrollWidth > t.clientWidth }; })()`), (at) => at.isThere, 3000);
  expect(tip.isThere && /Claude|Codex/.test(tip.text) && !tip.isCut && tip.box[0] >= 0 && tip.box[2] < tip.panel, `the name of a face stands beside the dock, all of it (${js(tip)})`);
  const at = [(tip.box[0] + tip.box[2]) / 2, (tip.box[1] + tip.box[3]) / 2].map((v) => v * dock.scale);
  const under = () => run.desktop.ask('hit', Math.round(left + at[0]), Math.round(top + at[1]));
  expect(await until(under, (window) => window === dock.window, 2000) === dock.window, 'and the window has the room for it');
  await sleep(300);
  await shot(page, 'dock-tip.png');
  await page.evaluate(`document.getElementById('view').dispatchEvent(new PointerEvent('pointerleave'))`);
  expect(await until(under, (window) => window !== dock.window, 2000) !== dock.window, 'gone, its place belongs to the program behind');
}

async function behindAWindow(run, page) {
  const { desktop } = run;
  await desktop.ask('come', 'wide');
  await sleep(4000);
  expect(await modeOf(page) === 'out', 'a window over its place changes nothing');
  await named(run, page);
  await run.page.evaluate('window.mc.behaviour.set({ dock: { autoHide: true } })');
  expect(await until(() => modeOf(page), (mode) => mode === 'handle', 6000) === 'handle', 'behind a window it is a handle');
  await sleep(400);
  let { dock } = await run.desk({ look: true });
  const small = await depth(run, dock);
  expect(small > 0 && small <= 6 * dock.scale, `that takes ${small} px of the window over it`);
  await run.desk({ run: 'dock', script: `chrome.webview.postMessage({ what: 'hover', on: true })` });
  expect(await until(() => modeOf(page), (mode) => mode === 'out', 3000) === 'out', 'a pointer that rests on it brings it back');
  await sleep(1500);
  expect(await modeOf(page) === 'out', 'and it stays while the pointer is there');
  await run.desk({ run: 'dock', script: `chrome.webview.postMessage({ what: 'hover', on: false })` });
  expect(await until(() => modeOf(page), (mode) => mode === 'handle', 4000) === 'handle', 'without it the dock goes back');
  await desktop.ask('come');
  expect(await until(() => modeOf(page), (mode) => mode === 'out', 6000) === 'out', 'with the window it comes back for good');
  const front = await desktop.ask('front');
  expect(front.hasFocus && front.lost === 0, `the program in front kept the keyboard (${js(front)})`);
}

/** The row of the View menu, while a window covers the place of the dock. */
async function switched(run, page) {
  const toggle = () => run.page.evaluate('window.mc.desk.toggleDock()');
  await run.desktop.ask('come', 'wide');
  await until(() => modeOf(page), (mode) => mode === 'handle', 6000);
  page.close();
  expect(await toggle() === 'hidden' && !(await run.look((l) => !l.dock?.visible, 9000)).dock?.visible, 'the row of the View menu hides the dock');
  expect(await toggle() === 'shown', 'and asks for it again');
  const next = await run.pageOf('desk-dock.html');
  expect(await until(() => modeOf(next), (mode) => mode === 'out', 9000) === 'out', 'then it stands over the window that covers its place');
  expect(await until(() => modeOf(next), (mode) => mode === 'handle', 12000) === 'handle', 'and goes to its handle after a moment');
  const { dock } = await run.desk({ look: true });
  const buttons = await run.desktop.ask('buttons', dock.window);
  expect(buttons.length === 4, `a screen reader finds all of it there (${js(buttons)})`);
  await run.desktop.ask('come');
  await until(() => modeOf(next), (mode) => mode === 'out', 6000);
  return next;
}

/** The menu of the system itself: it lies over the dock, whatever comes to the front meanwhile. */
async function realMenu(run, page, edge) {
  const { desktop } = run;
  const MENU = '#32768';
  const { dock } = await run.desk({ look: true });
  const [left, top, width] = dock.rect;
  const [x, y] = (await page.evaluate(seat(0)));
  const over = (dx, dy) => desktop.ask('over', left + x + dx, top + y + dy);
  // Towards the middle of the screen the menu leaves the dock, so the point is one that both have.
  const at = [edge === 'left' ? 4 : -4, 4];
  const close = async () => {
    await desktop.ask('post', dock.window, 0x1f, 0, 0);
    return until(() => over(...at), (name) => name !== MENU, 5000);
  };
  await desktop.ask('click', dock.window, x, y, 'right');
  const opened = await until(() => over(...at), (name) => name === MENU, 5000);
  expect(opened === MENU, `the menu of a face opens over the dock at the ${edge} edge (${opened})`);
  await desktop.ask('stir');
  await run.page.evaluate(`window.mc.behaviour.set({ dock: { offset: 0.51 } })`);
  await sleep(700);
  expect(await over(...at) === MENU, 'and stays over it when another window comes to the front and the dock changes');
  expect(await close() !== MENU, 'it closes');
  await run.page.evaluate(`window.mc.behaviour.set({ dock: { offset: null } })`);
  await sleep(300);
  const buttons = await desktop.ask('buttons', dock.window);
  await desktop.ask('press', dock.window, buttons.length - 1);
  const [panel, from] = await page.evaluate(`(({ width, top }) => [width, top].map((v) => v * devicePixelRatio))(document.getElementById('view').getBoundingClientRect())`);
  const beside = () => desktop.ask('over', edge === 'left' ? left + panel + 12 : left + width - panel - 12, top + from + 16 * dock.scale + 12);
  expect(await until(beside, (name) => name === MENU, 5000) === MENU, 'one that a screen reader asked for opens beside the dock');
  await desktop.ask('post', dock.window, 0x1f, 0, 0);
  await until(beside, (name) => name !== MENU, 5000);
  const front = await desktop.ask('front');
  expect(front.hasFocus, `and the program in front has the keyboard again (${js(front)})`);
}

async function menus(run, page) {
  const { desktop } = run;
  const { dock } = await run.desk({ look: true });
  /** The rows of the menu that a click opens, and what picking one of them says. */
  const pick = async (row, at, button = 'right') => {
    await run.desk({ take: true });
    await run.desk({ pick: row });
    await desktop.ask('click', dock.window, ...at, button);
    const rows = [];
    await until(async () => { rows.push(...(await run.desk({ take: true })).menus); return rows; }, (all) => all.length > 0, 5000);
    return rows[0] ?? [];
  };
  // It was just switched on: its window may still come out.
  await until(() => modeOf(page), (mode) => mode === 'out', 5000);
  await sleep(1000);
  const rows = await pick(null, await page.evaluate(seat(0)));
  expect(rows.length === 9 && rows[3] === null, `the right button on a face opens its menu (${js(rows)})`);
  const plain = await pick(null, await page.evaluate(middle('[data-testid="desk-new"]')));
  expect(plain.length === 5, `beside a face the one of the dock (${js(plain)})`);
  expect(js(await pick(null, await page.evaluate(middle('[data-testid="desk-menu"]')), 'left')) === js(plain), 'and so do the three points');
  await pick(2, await page.evaluate(seat(0)));
  const pins = (await until(() => chosen(run), ({ dock: d }) => d?.pins !== undefined, 4000)).dock?.pins;
  expect(js(pins) === js(['builtin:codex']), `an agent taken off leaves the other one (${js(pins)})`);
  await run.page.evaluate(`window.mc.behaviour.set({ dock: { pins: ['builtin:claude', 'builtin:codex'] } })`);
  await until(() => seatsOf(page), (all) => all.length === 2, 4000);

  await pick(2, await page.evaluate(middle('[data-testid="desk-new"]')));
  const bye = await until(() => textOf(page), (text) => text.endsWith('.'), 4000);
  await shot(page, 'dock-goodbye.png');
  const { dock: hidden } = await run.look((l) => !l.dock?.visible, 9000);
  expect(!hidden?.visible && (await chosen(run)).dock.on === false, `switched off, it says where it is and goes (${js(bye)})`);
  await run.page.evaluate('window.mc.behaviour.set({ dock: { on: null } })');
  expect((await run.look((l) => l.dock?.visible, 20000)).dock?.visible, 'switched on in the app it is there again');
  page.close();
  // Switched off, its window and page were gone.
  const next = await run.pageOf('desk-dock.html');
  await until(() => seatsOf(next), (all) => all.length === 2, 5000);
  await waitFor(next, `!document.body.classList.contains('is-away') && document.getAnimations().length === 0`, 5000, 'the end of its way in');
  return next;
}

async function pulled(run, page) {
  const { desktop } = run;
  let { dock } = await run.desk({ look: true });
  const [w, scale] = [dock.window, dock.scale];
  const lparam = (x, y) => ((Math.round(y) & 0xffff) << 16) | (Math.round(x) & 0xffff);
  const mouse = (kind, x, y) => desktop.ask('post', w, WM[kind], kind === 'up' ? 0 : 1, lparam(x, y));

  const [x, y] = await page.evaluate(seat(0));
  await mouse('down', x, y);
  for (const dy of [10, 30, 50]) { await mouse('move', x, y + dy * scale); await sleep(60); }
  await shot(page, 'dock-held.png');
  await mouse('up', x, y + 50 * scale);
  const pins = (await until(() => chosen(run), ({ dock: d }) => d?.pins?.[0] === 'builtin:codex', 4000)).dock.pins;
  expect(js(pins) === js(['builtin:codex', 'builtin:claude']), `a face pulled down changes places (${js(pins)})`);

  const [right, , width, height] = dock.rect;
  // The window is higher than the dock in it.
  const grip = [width - 28 * scale, (await page.evaluate(`document.getElementById('view').offsetTop`) + 20) * scale];
  await mouse('down', ...grip);
  await mouse('move', grip[0], grip[1] + 12);
  await sleep(400);
  // Every point is told from where the window is by then.
  await mouse('move', 40 - right, grip[1] + 12);
  ({ dock } = await run.look((l) => l.dock.rect[0] < right - 200, 5000));
  await mouse('up', 40 - dock.rect[0], grip[1] + 12);
  const kept = (await until(() => chosen(run), ({ dock: d }) => d?.edge === 'left', 4000)).dock;
  expect(kept.edge === 'left' && dock.rect[0] <= 0, `pulled by its free part it goes to the other edge and stays there (${js(kept)}, ${js(dock.rect)})`);
  await sleep(300);
  await shot(page, 'dock-left.png');
  ({ dock } = await run.desk({ look: true }));
  expect(await desktop.ask('hit', dock.rect[0] + 28 * scale, dock.rect[1] + Math.round(height / 2)) === w, 'where the pointer finds it');
  await realMenu(run, page, 'left');
  await run.page.evaluate('window.mc.behaviour.set({ dock: { edge: null, offset: null, screen: null } })');
  await run.look((l) => l.dock.rect[0] > 200, 5000);
  await realMenu(run, page, 'right');
}

async function scales(run) {
  for (const scale of [1, 1.5, 2]) {
    await run.desk({ sky: { top: true, scale } });
    const { dock } = await run.desk({ look: true });
    // WM_DISPLAYCHANGE: Windows takes no WM_DPICHANGED from another process.
    await run.desktop.ask('post', dock.window, 0x7e, 0, 0);
    await run.look((l) => l.dock.scale === scale, 6000);
    await sleep(500);
    const page = await run.pageOf('desk-dock.html');
    expect(await page.evaluate('devicePixelRatio') === scale, `it is sharp at ${scale * 100} percent`);
    await shot(page, `dock-${scale * 100}.png`);
    page.close();
  }
  await run.desk({ sky: { top: true } });
}

async function somebodyWaits(run) {
  // The app was closed in the middle of an answer: that chat needs the user.
  seedChats(run, true);
  await run.start({ sees: 'wide' });
  await run.page.evaluate('window.mc.behaviour.set({ dock: { autoHide: true } })');
  const page = await run.pageOf('desk-dock.html');
  await until(() => modeOf(page), (mode) => mode === 'peek', 45000);
  await sleep(400);
  const { dock } = await run.desk({ look: true });
  const name = await page.evaluate(`document.querySelector('[data-peeking]')?.ariaLabel`);
  expect(await modeOf(page) === 'peek' && /Codex/.test(name), `behind a window the agent that waits looks out (${js(name)})`);
  await shot(page, 'dock-peek.png');
  const at = await page.evaluate(middle('[data-peeking]'));
  const [x, y] = dock.rect;
  const point = [dock.rect[2] - 16 * dock.scale, at[1]];
  expect(await run.desktop.ask('hit', x + point[0], y + point[1]) === dock.window, 'and the pointer finds it');
  await run.desktop.ask('click', dock.window, ...point);
  const chat = await run.pageOf('desk-chat.html');
  const head = await until(() => chat.evaluate(`document.querySelector(${js(tid('small-chat-head'))})?.textContent ?? ''`), (text) => text.includes('Second'), 15000);
  expect(/Codex/.test(head) && head.includes('Second'), `a click opens its chat in the small window (${js(head)})`);
  await shot(chat, 'dock-chat.png');
  const lit = () => page.evaluate(`[...document.querySelectorAll('[data-open]')].map((node) => node.ariaLabel)`);
  await sleep(600);
  const joined = (await run.desk({ look: true })).dock;
  const [left, top, , height] = joined.rect;
  expect(js(joined.rect) === js(dock.rect), `the dock stands still while its chat grows (${js(joined.rect)})`);
  expect((await lit()).length === 1 && /Codex/.test((await lit())[0]), `the face of the open chat is lit (${js(await lit())})`);
  const over = await run.desktop.ask('hit', left + 200 * joined.scale, top + height / 2);
  expect(over !== joined.window && over !== 0, 'the window of the chat lies in the shape, in front of the dock');
  expect(await run.desktop.ask('hit', left + 7 * joined.scale, top + height / 2) === joined.window, 'and around it is the dock itself');
  expect(![joined.window, over].includes(await run.desktop.ask('hit', left + 1, top + height / 2)), 'beside the shape the pointer finds the program behind');
  await shot(page, 'dock-joined.png');
  await run.desktop.ask('click', joined.window, ...await page.evaluate(middle('[data-open]')));
  expect(await until(() => run.desktop.ask('hit', left + 200 * joined.scale, top + height / 2), (window) => window !== over, 3000) !== over && (await lit()).length === 0, 'a second click takes it back into the dock');
  chat.close();
  page.close();
}

const PARTS = {
  async dock() {
    // As somebody leaves the app who has written with agents and works in the grid again: only open chats start the chat service.
    const run = new DeskRun({ agentMode: { openThreads: CHATS, shownThreads: [] } });
    try {
      const first = await firstTime(run);
      await behindAWindow(run, first);
      const page = await menus(run, await switched(run, first));
      await pulled(run, page);
      await scales(run);
      page.close();
      await run.end();
      await somebodyWaits(run);
      const log = join(run.root, 'data', 'crash.log');
      const errors = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => /^\S+ (error|fatal) /.test(line)) : [];
      expect(errors.length === 0, `no error in crash.log (${errors.slice(0, 3).join(' | ')})`);
    } finally {
      await run.clean();
    }
  },
};

const asked = process.argv.slice(2).filter((name) => name in PARTS);
for (const name of asked.length ? asked : Object.keys(PARTS)) await PARTS[name]();
console.log(problems.length ? `${problems.length} problems` : 'the desktop: ok');
process.exit(problems.length ? 1 : 0);
