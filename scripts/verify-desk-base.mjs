// The windows on the desktop in the real app (Windows): the dock and the island with views this script gives them, and the
// small chat. The app runs on a Win32 desktop of its own (own-desktop.mjs), so nothing shows up, clicks or takes the keyboard
// where somebody works.
//
//   npm run build:check
//   node scripts/verify-desk-base.mjs
//   node scripts/verify-desk-base.mjs --numbers       what the windows cost instead (10 to 20 minutes)
//   node scripts/verify-desk-base.mjs --starts        only the time of the start
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedChatApp } from './chat-app.mjs';
import { noPrograms } from './app-env.mjs';
import { processTree } from './cli-guard.mjs';
import { OwnDesktop } from './own-desktop.mjs';
import { bridgeCall, ensureShots } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';

const VIEWS = JSON.parse(readFileSync(join(import.meta.dirname, '../test/fixtures/desk-views.json'), 'utf8'));
const AGENTS = VIEWS.dock.agents;
const js = JSON.stringify;
const WM_DPICHANGED = 0x2e0;
const NO_ACTIVATION = 3;
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };

/** Asks until `ready(answer)` is true; the last answer either way. */
async function until(ask, ready, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const answer = await ask();
    if (ready(answer) || Date.now() > end) return answer;
    await sleep(150);
  }
}

class Run {
  root = mkdtempSync(join(tmpdir(), 'desk-base-'));

  async start({ offscreen = false, env = {} } = {}) {
    this.port = await freePort();
    const { dataDir } = this.seed ??= seedChatApp(this.root);
    const extraEnv = { ...noPrograms(), ...env };
    this.desktop = offscreen ? null : new OwnDesktop();
    this.child = launchApp({ dataDir, scratch: this.root, port: this.port, offscreen, extraEnv, ownDesktop: this.desktop?.spawn });
    this.app = this.desktop ? await this.desktop.started : this.child.pid;
    this.page = await connectPage(this.port, { timeoutMs: 60000 });
    await waitFor(this.page, 'window.__mc?.useStore?.getState?.().ready === true', 60000, 'the main window');
    if (this.desktop) {
      await this.desk({ sky: { top: true } });
      await this.desktop.ask('come');
    }
  }
  desk(args) { return bridgeCall(this.page.evaluate, 'desk', args); }
  hold(dock, island = null) { return this.desk({ hold: dock || island ? { dock, island } : null }); }
  look(ready, timeoutMs) { return until(() => this.desk({ look: true }), ready, timeoutMs); }
  /** What a page said until `ready` says it is enough. */
  async said(ready) {
    const words = [];
    await until(async () => { words.push(...(await this.desk({ take: true })).words.map(({ word }) => word)); return words; }, ready, 5000);
    return words;
  }
  async target(name) {
    const list = await until(async () => (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json(), (all) => all.some((t) => t.url.includes(name)));
    return list.find((t) => t.url.includes(name));
  }
  async pageOf(name) { return connectPage(this.port, { match: (await this.target(name))?.id, timeoutMs: 10000 }); }
  async end() {
    this.page?.close();
    this.desktop?.close();
    if (this.child && await waitExit(this.child, 5000) === null) killTree(this.child);
    this.child = null;
  }
}

/** The middle of an element of a page, in pixels of its window. */
const middle = (selector, n = 0) => `(() => { const r = document.querySelectorAll(${js(selector)})[${n}].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2].map((v) => Math.round(v * devicePixelRatio)); })()`;

async function shot(page, name) {
  await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 120, g: 130, b: 140, a: 1 } });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  await page.send('Emulation.setDefaultBackgroundColorOverride');
  const file = join(ensureShots(), name);
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`     ${file}`);
}

async function panels(run) {
  const { desktop } = run;
  const before = await run.desk({ look: true });
  expect(before.dock === null && before.island === null, 'no window while there is nothing to show');
  await desktop.ask('come');
  await run.hold(AGENTS, VIEWS.island.rest);
  let seen = await run.look((l) => l.dock?.visible && l.island?.visible, 45000);
  expect(seen.dock?.visible && seen.island?.visible, 'the dock and the island show up');
  const front = await desktop.ask('front');
  expect(front.hasFocus && front.lost === 0, `the program in front kept the keyboard (${js(front)})`);

  const [x, y, width, height] = seen.dock.rect;
  const scale = seen.dock.scale;
  expect(width === Math.round(56 * scale) && height === Math.round((36 + 48 * 5) * scale), `the dock has the size of its seats (${js(seen.dock)})`);
  expect(await desktop.ask('hit', x + width / 2, y + height / 2) === seen.dock.window, 'the pointer finds the dock');
  expect(await desktop.ask('hit', x + 2, y + 2) !== seen.dock.window, 'the corner beside it belongs to the desktop');
  const [ix, iy, iwidth, iheight] = seen.island.rect;
  expect(await desktop.ask('hit', ix + iwidth / 2, iy + 20 * scale) === seen.island.window && await desktop.ask('hit', ix + iwidth / 2, iy + iheight - 20) !== seen.island.window, 'the island is its pill and nothing more');
  const inside = await desktop.ask('children', seen.dock.window);
  expect(inside.every(({ enabled }) => !enabled), `no window of the browser in it takes the keyboard (${js(inside)})`);
  const names = await desktop.ask('buttons', seen.dock.window);
  expect(js(names) === js([...AGENTS.seats.map((seat) => seat.label), AGENTS.terminals.label, AGENTS.labels.plus]), `a screen reader reads the dock (${js(names)})`);

  await run.desk({ take: true });
  await desktop.ask('press', seen.dock.window, 1);
  const pressed = await run.said((all) => all.some((w) => w.what === 'open'));
  expect(pressed.some((w) => w.what === 'open' && w.key === '2'), `and presses a seat of it (${js(pressed)})`);

  const dock = await run.pageOf('desk-dock.html');
  await shot(dock, 'desk-dock.png');
  await run.desk({ take: true });
  const at = await dock.evaluate(middle('[data-testid="desk-seat"]', 1));
  expect(await desktop.ask('click', seen.dock.window, ...at) === NO_ACTIVATION, 'a click does not bring the dock to the front');
  let words = await run.said((all) => all.some((w) => w.what === 'open'));
  expect(words.some((w) => w.what === 'open' && w.key === '2') && words.some((w) => w.what === 'hover' && w.on), `the click arrives (${js(words)})`);
  await desktop.ask('click', seen.dock.window, ...at, 'right');
  words = await run.said((all) => all.some((w) => w.what === 'menu'));
  expect(words.some((w) => w.what === 'menu' && w.key === '2'), `the right click arrives (${js(words)})`);
  const kept = await desktop.ask('front');
  expect(kept.hasFocus && kept.lost === 0, `the clicks left the keyboard where it was (${js(kept)})`);

  const locked = await dock.evaluate(`(async () => ({
    tauri: '__TAURI_INTERNALS__' in window || 'mc' in window,
    fetch: await fetch('/desk-dock.html').then(() => 'answered', () => 'refused'),
    opened: window.open('https://example.invalid/') !== null,
    inline: (() => { const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.append(s); return window.__inline === 1; })(),
  }))()`);
  expect(js(locked) === js({ tauri: false, fetch: 'refused', opened: false, inline: false }), `the page has no way out (${js(locked)})`);
  await dock.evaluate(`void (location.href = 'http://tauri.localhost/index.html')`);
  await sleep(500);
  expect(await dock.evaluate('location.href') === 'http://desk.localhost/desk-dock.html', 'the page stays where it is');

  await run.hold(AGENTS, VIEWS.island.ask);
  const island = await run.pageOf('desk-island.html');
  await waitFor(island, `!!document.querySelector('[data-testid="desk-answer"]')`, 5000, 'the request on the island');
  words = await run.said((all) => all.some((w) => w.what === 'drawn'));
  const size = words.find((w) => w.what === 'size');
  expect(size?.width === 400 && words.some((w) => w.what === 'drawn'), `the island says what it needs and what it shows (${js(words)})`);
  await sleep(400);
  const low = await desktop.ask('hit', ix + iwidth / 2, Math.round(iy + (8 + size.height - 4) * scale));
  expect(low === seen.island.window, 'the window grew with the request');
  await shot(island, 'desk-island.png');
  await desktop.ask('click', seen.island.window, ...await island.evaluate(middle('.is-allow')));
  words = await run.said((all) => all.some((w) => w.what === 'click'));
  expect(words.some((w) => w.what === 'click' && w.ticket === 't1' && w.n === 1), `the answer arrives (${js(words)})`);

  await desktop.ask('come', 'full');
  seen = await run.look((l) => !l.dock.visible && !l.island.visible, 6000);
  expect(!seen.dock.visible && !seen.island.visible, 'both go for a program that fills the screen');
  await desktop.ask('come');
  seen = await run.look((l) => l.dock.visible && l.island.visible, 6000);
  expect(seen.dock.visible && seen.island.visible, 'and come back after it');

  await run.desk({ sky: { top: true, scale: 1.5 * scale } });
  await desktop.ask('post', seen.dock.window, WM_DPICHANGED, 0, 0);
  const big = (await run.look((l) => l.dock.scale === 1.5 * scale, 6000)).dock;
  await sleep(500);
  expect(big.rect[2] === Math.round(84 * scale) && big.rect[0] + big.rect[2] === x + width, `another scale: as large as it should be, at the same edge (${js(big)})`);
  expect(await dock.evaluate('devicePixelRatio') === 1.5 * scale, 'and the page is sharp in it');
  await run.desk({ sky: { top: true } });
  await desktop.ask('post', seen.dock.window, WM_DPICHANGED, 0, 0);
  await run.look((l) => l.dock.scale === scale, 6000);

  await run.desk({ take: true });
  dock.send('Page.crash').catch(() => undefined);
  const orders = [];
  await until(async () => { orders.push(...(await run.desk({ take: true })).orders); return orders; }, (all) => all.includes('build desk-dock') && all.includes('show desk-dock'), 15000);
  dock.close();
  const again = await run.pageOf('desk-dock.html');
  await waitFor(again, `document.querySelectorAll('[data-testid="desk-seat"]').length === 3`, 10000, 'the seats after the crash').catch(() => undefined);
  expect(orders.includes('build desk-dock') && await again.evaluate(`document.querySelectorAll('[data-testid="desk-seat"]').length`) === 3, `a dead page comes back with its picture (${js(orders)})`);
  expect((await run.desk({ look: true })).island.visible, 'the island did not notice');
  again.close();
  island.close();

  await run.hold(null);
  seen = await run.look((l) => !l.dock?.visible && !l.island?.visible);
  expect(!!seen.dock && !seen.dock.visible, 'out of sight they are kept');
  seen = await run.look((l) => !l.dock && !l.island, 66000);
  expect(!seen.dock && !seen.island, 'and gone after a minute');
  const end = await desktop.ask('front');
  expect(end.hasFocus && end.lost === 0, `the program in front never lost the keyboard (${js(end)})`);
}

/** The page of the small chat once it knows the state. */
async function openChat(run) {
  await run.desk({ chat: true });
  const chat = await run.pageOf('desk-chat.html');
  await waitFor(chat, `document.querySelector('[data-testid="desk-chat"]')?.getAttribute('aria-busy') === 'false'`, 15000, 'the state of the small chat');
  return chat;
}

async function smallChat(run) {
  let chat = await openChat(run);
  const state = await chat.evaluate('window.mc.desk.chatState()');
  expect(state.projects.length === 1 && Object.keys(state.projects[0]).join() === 'id,name', `the small chat knows the project by name (${js(state).slice(0, 200)})`);
  const refused = await chat.evaluate(`Promise.all(['loadSnapshot', 'listSessions', 'getUsage'].map((name) => window.mc[name]('x').then(() => name, (e) => e.code ?? 'refused')))`);
  expect(!refused.some((r) => ['loadSnapshot', 'listSessions', 'getUsage'].includes(r)), `it is refused the rest of the app (${js(refused)})`);
  expect(Array.isArray(await chat.evaluate('window.mc.chat.list()')), 'it reads the chats');
  await chat.evaluate(`window.__states = []; window.mc.on('desk:chatState', (s) => window.__states.push(s.language)); window.mc.on('state:changed', () => window.__states.push('state:changed')); 0`);
  const other = state.language === 'de' ? 'fr' : 'de';
  await run.page.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, language: ${js(other)} } })), 0`);
  const heard = await until(() => chat.evaluate('window.__states'), (all) => all.length > 0, 5000);
  expect(js(heard) === js([other]), `it hears of a change without the state (${js(heard)})`);
  expect(await chat.evaluate(`window.open('https://example.invalid/') === null`), 'it opens no window');

  const file = join(run.root, 'plik \u0105 1.txt');
  writeFileSync(file, 'x');
  const { result } = await chat.send('Runtime.evaluate', { expression: `Object.assign(document.createElement('input'), { type: 'file' })` });
  await chat.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
  const given = await chat.send('Runtime.callFunctionOn', {
    objectId: result.objectId, awaitPromise: true, returnByValue: true,
    functionDeclaration: 'async function () { const from = performance.now(); const paths = await window.mc.pathsForFiles([...this.files]); return { paths, ms: Math.round(performance.now() - from) }; }',
  });
  expect(js(given.result.value?.paths) === js([file]) && given.result.value.ms < 1000, `it gets the path of a file at once (${js(given.result.value)})`);

  // Three times its page comes back by itself; after that the window goes, and the next one asked for works.
  for (let n = 1; n <= 4; n++) {
    await chat.evaluate('window.__dies = true');
    chat.send('Page.crash').catch(() => undefined);
    await sleep(1000);
    chat.close();
    if (n < 4) {
      chat = await openChat(run);
      expect(await chat.evaluate('window.__dies === undefined'), `its dead page is loaded again (${n})`);
    }
  }
  const pages = await until(async () => (await fetch(`http://127.0.0.1:${run.port}/json/list`)).json(), (all) => !all.some((t) => t.url.includes('desk-chat.html')));
  expect(!pages.some((t) => t.url.includes('desk-chat.html')), 'a page that keeps dying is given up');
  chat = await openChat(run);
  expect(Array.isArray(await chat.evaluate('window.mc.chat.list()')), 'and the next small chat works');
  const deaths = readFileSync(join(run.root, 'data', 'crash.log'), 'utf8').match(/small chat renderer gone/g) ?? [];
  expect(deaths.length === 4, `crash.log has each of them (${deaths.length})`);
  chat.close();
  await run.desk({ chat: false });
}

const powershell = (script) => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 }));

/** Every process of the app: its private memory in MiB and its processor time in ms. */
function cost(app) {
  const ids = processTree(app).filter(({ name }) => /^(unimux|msedgewebview2)\.exe$/i.test(name)).map(({ pid }) => pid);
  const rows = [powershell(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Where-Object { @(${ids}) -contains $_.ProcessId } | ForEach-Object { @{ pid = $_.ProcessId; page = [string]$_.CommandLine -match '--type=renderer'; memory = $_.PrivatePageCount / 1MB; time = ($_.UserModeTime + $_.KernelModeTime) / 1e4 } })`)].flat();
  return new Map(rows.map(({ pid, ...row }) => [pid, row]));
}

/** The longest answers of the app while `during` goes on: its UI thread takes every one of them, as it hands out the terminals' output. */
async function held(run, during) {
  await run.page.evaluate(`(window.__held = [], window.__holds = true, void (async () => {
    while (window.__holds) { const t = performance.now(); await window.mc.behaviour.get(); window.__held.push(performance.now() - t); await new Promise((r) => setTimeout(r, 2)); }
  })())`);
  await during();
  return run.page.evaluate('(window.__holds = false, Math.round(Math.max(...window.__held)))');
}

/** What the windows cost, in a run of its own. The numbers of the plan's budget; the time of the start is in `starts`. */
async function numbers(run) {
  const REST = 60000;
  await sleep(10000);
  const calm = await held(run, () => sleep(5000));
  const without = cost(run.app);
  const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
  const pagesOf = (all) => [...all].filter(([pid]) => !without.has(pid)).map(([, row]) => row);
  // The page of the main window does its own work: only the new processes and those all pages share count.
  const own = (all) => [...all].filter(([pid, row]) => !(without.has(pid) && row.page)).map(([, row]) => row);
  /** Processor time at rest, in percent of a core. */
  const rest = async () => {
    const [from, at] = [cost(run.app), Date.now()];
    await sleep(REST);
    const to = cost(run.app);
    const share = (rows) => (sum(rows(to), 'time') - sum(rows(from), 'time')) / (Date.now() - at) * 100;
    return { to, pages: share(pagesOf), all: share(own) };
  };
  const builds = [];
  const seen = [];
  for (const [name, dock, island, most] of [['the dock', AGENTS, null, 30], ['the dock and the island', AGENTS, VIEWS.island.rest, 55]]) {
    builds.push(await held(run, async () => {
      await run.hold(dock, island);
      await run.look((l) => l.dock?.visible && (!island || l.island?.visible), 45000);
      await sleep(1000);
    }));
    await sleep(10000);
    const now = await rest();
    const pages = pagesOf(now.to);
    expect(sum(pages, 'memory') <= most, `${name}: ${sum(pages, 'memory').toFixed(1)} MiB of ${most} in ${pages.length} processes`);
    seen.push([name, now]);
  }
  await run.hold(null);
  await run.look((l) => !l.dock && !l.island, 66000);
  await sleep(5000);
  const none = await rest();
  expect(pagesOf(none.to).length === 0, 'without them no process of theirs is left');
  for (const [name, now] of seen) expect(now.all - none.all <= 0.1, `${name}: ${now.all.toFixed(3)} percent of a core at rest (the pages ${now.pages.toFixed(3)}), without them ${none.all.toFixed(3)}`);
  expect(Math.max(...builds) - calm <= 100, `a build held the UI thread for at most ${builds.join(' and ')} ms (${calm} ms without one)`);
}

/**
 * The time from the start of the process until its page runs (startup.log), with and without the desktop, in turn. Programs
 * beside it make single starts seconds slower, so the middle one counts, and only once enough starts make it a steady one:
 * how many depends on their spread, never on the answer.
 */
async function starts(run) {
  const BATCH = 8;
  const MOST = 40;
  const STEADY_MS = 15;
  const times = { on: [], off: [] };
  const log = join(run.root, 'data', 'startup.log');
  const at = (all, part) => all.toSorted((x, y) => x - y)[Math.floor((all.length - 1) * part)];
  const isSteady = (all) => (at(all, 0.75) - at(all, 0.25)) / Math.sqrt(all.length) <= STEADY_MS;
  const areSteady = () => isSteady(times.on) && isSteady(times.off);
  do {
    for (let i = 0; i < BATCH; i++) {
      for (const way of i % 2 ? ['off', 'on'] : ['on', 'off']) {
        await run.start({ env: { MC_FEATURES: `desk=${way}` } });
        const boot = await until(() => /renderer-boot=(\d+)/.exec(readFileSync(log, 'utf8').trim().split('\n').at(-1))?.[1], Boolean, 5000);
        times[way].push(Number(boot));
        await run.end();
      }
    }
  } while (!areSteady() && times.on.length < MOST);
  const said = (all) => `${at(all, 0.5)} ms (${at(all, 0.25)} to ${at(all, 0.75)})`;
  expect(areSteady(), `${times.on.length} starts of each kind say enough; if not, the computer was too busy to tell`);
  expect(at(times.on, 0.5) - at(times.off, 0.5) <= 50, `the middle start: ${said(times.on)}, without the desktop ${said(times.off)}`);
}

async function main() {
  const run = new Run();
  try {
    if (process.argv.includes('--starts')) return await starts(run);
    if (process.argv.includes('--numbers')) {
      await run.start();
      await numbers(run);
      await run.end();
      await starts(run);
      return;
    }
    await run.start();
    await panels(run);
    await smallChat(run);
    const log = readFileSync(join(run.root, 'data', 'crash.log'), 'utf8').split('\n').filter((line) => /^\S+ (error|fatal) /.test(line));
    expect(log.length === 0, `no error in crash.log (${log.slice(0, 3).join(' | ')})`);
    await run.end();
    for (const parked of [false, true]) {
      await run.start({ offscreen: true, env: parked ? { MC_DESK: '1' } : {} });
      await run.hold(AGENTS);
      const { dock } = await run.look((l) => l.dock?.visible, parked ? 45000 : 8000);
      expect(parked ? dock?.rect[0] > 15000 : dock === null, parked ? `with MC_DESK the dock of an off-screen run is parked (${js(dock?.rect)})` : 'an off-screen run has no dock');
      await run.end();
    }
  } finally {
    await run.end().catch(() => undefined);
    rmSync(run.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

await main();
console.log(problems.length ? `${problems.length} problems` : 'the windows on the desktop: ok');
process.exit(problems.length ? 1 : 0);
