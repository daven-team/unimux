// The theme in the real app (check build, scratch data and home; Windows; about a minute and a half): every window has the colours of the
// theme the user chose, from its first picture on, and a change flows over the windows of the app (theme/flow.ts) while those on the
// desktop follow at once: the colours of a page are the old ones, then the new ones, never mixed. The app runs on a Win32 desktop of its own
// (own-desktop.mjs), so nothing shows up where somebody works.
//   A. A start in light: the start screen, then the main window, the settings, a window of its own, the dock, the island and the
//      small chat. The user picks Dark in the settings while nine terminals run and the windows change their size: all of them are
//      dark within 1.2 s and no frame mixes the two themes. Three fast changes, one with reduced motion, one while the window is
//      minimized, and a page that loads again.
//   B. A start in dark, with every window too, then the theme of the system.
//   C. A window of its own with four terminals, filmed as the browser shows it (`film`): the circle is the first thing one sees of
//      the new theme. Then flows that are refused, cut short by another change, or by the window that is minimized: all of it is new.
// In A and B every page is recorded from before its own first line on (`recordFromTheStart`), so a flash of the other theme cannot be over
// before the script looks. The colours come from tokens.css; those behind the pages from the browser and from the window itself
// (`theme` of the test bridge). No picture shows the edge of a window while it grows: pictures come from the browser, and nothing
// can be taken from a desktop nobody sees. The native menus of the dock and the icon next to the clock are not looked at either:
// they open only where somebody works.
// C has no recorder: a page that asks for every frame gets the change of the theme in time, and hides the fault it is there for.
// Pictures: theme-<window>-<theme>.png in the shots folder.
//
// Always the interface of the build itself: MC_UI_DIR loads a page a second time, which has no start screen and no first frame.
//
//   npm run build:check && node scripts/verify-theme.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { decodePng, hexRgb, pixel } from './caption-lib.mjs';
import { PAUSE_MS } from './desk-app.mjs';
import { OwnDesktop } from './own-desktop.mjs';
import { bridgeCall, ensureShots } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import { TOKENS_CSS, parseTokens, resolveToken } from './tokens-lib.mjs';

if (process.platform !== 'win32') throw new Error('verify-theme is Windows only');
const js = JSON.stringify;
const shots = ensureShots();
delete process.env.MC_UI_DIR;
let failed = false;
const check = (name, ok, detail = '') => { failed ||= !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` - ${detail}` : ''}`); };

/** The colours each window is asked for, per theme. */
const NAMES = ['--surface-chrome', '--surface-desk', '--surface-card', '--surface-field', '--border-subtle', '--border-strong', '--text-primary', '--text-secondary', '--accent'];
const TOKENS = Object.fromEntries(['dark', 'light'].map((theme) => {
  const all = parseTokens(readFileSync(TOKENS_CSS, 'utf8'), theme);
  return [theme, Object.fromEntries(NAMES.map((name) => [name, resolveToken(all, name)]))];
}));
if (TOKENS.light['--surface-chrome'] === TOKENS.dark['--surface-chrome']) throw new Error('tokens.css has no light colours');
/** A colour of tokens.css as a page answers it. */
const rgb = (theme, name) => `rgb(${hexRgb(TOKENS[theme][name]).join(', ')})`;
const other = (theme) => (theme === 'light' ? 'dark' : 'light');
const VIEWS = JSON.parse(readFileSync(join(import.meta.dirname, '../test/fixtures/desk-views.json'), 'utf8'));

const scratch = mkdtempSync(join(tmpdir(), 'unimux-theme-'));
const project = join(scratch, 'project');
mkdirSync(project, { recursive: true });
let child = null;
let desktop = null;
let recorder = null;

/** Starts the app with `theme` saved and takes its page as early as it is there. `side`: of the grid that gets a window of its own. */
async function start(theme, { side: away = 1, isRecorded = true } = {}) {
  const dataDir = mkdtempSync(join(scratch, 'data-'));
  const grid = (id, side) => {
    const areas = Array.from({ length: side * side }, (_, i) => ({ col: i % side, row: Math.floor(i / side), colSpan: 1, rowSpan: 1 }));
    return { id, name: id, layout: { cols: side, rows: side, areas }, cells: areas.map((_, i) => ({ id: `cell-${id}-${i}`, profileId: 'shell' })) };
  };
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: 'p', settings: { language: 'en', appMode: 'cli', agentModeIntroDismissed: true, appearance: { theme } },
    projects: [{ id: 'p', name: 'theme', path: project, color: '#3b82f6', archive: [], activeTabId: 'stays', tabs: [grid('stays', 3), grid('goes', away)] }],
  }));
  const port = await freePort();
  desktop = new OwnDesktop();
  child = launchApp({ dataDir, scratch, port, offscreen: false, extraEnv: noPrograms(), ownDesktop: desktop.spawn });
  if (isRecorded) recorder = await recordFromTheStart(port);
  return { port, main: await connectPage(port, { timeoutMs: 45000 }) };
}
async function stop() {
  recorder?.close();
  desktop?.close();
  if (child && await waitExit(child, 5000) === null) killTree(child);
  child = desktop = recorder = null;
}
async function end({ main }) {
  main.close();
  await stop();
}
async function pageOf(port, part) {
  for (const until = Date.now() + 45000; Date.now() < until; await sleep(100)) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    const target = list.find((t) => t.url.includes(part));
    if (target) return connectPage(port, { match: target.id, timeoutMs: 10000 });
  }
  throw new Error(`no page ${part}`);
}
const picture = async (page) => {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  return Buffer.from(data, 'base64');
};
const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** What stands on the ground of the window, and what on the surface of the panels on the desktop. */
const ROOT = { surface: '--surface-chrome' };
const PANEL = { surface: '--surface-desk' };
const SHAPE = { ...PANEL, edge: '--border-strong' };

/**
 * Notes in every frame of a page which theme it has: the media query, `--surface-chrome`, what is painted behind everything (the
 * shape of a panel, the small chat or the page), the edge of a panel, the start screen and a card of the settings. An empty
 * word is something that is not there (yet) or that nothing is painted on: the start screen while the app comes in under its logo
 * (shell/opening.ts), and the small chat before its first words. `isFromStart`: nothing was on the screen before the first note.
 */
const RECORD = `(() => {
  if (window.__theme) return;
  const all = window.__theme = { isFromStart: !performance.getEntriesByType('paint').length, frames: [] };
  const of = (selector, what) => { const at = document.querySelector(selector); const style = at && getComputedStyle(at); return style && style.display !== 'none' ? style[what] : ''; };
  const look = () => {
    const root = document.documentElement;
    if (root) {
      const now = {
        theme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
        chrome: getComputedStyle(root).getPropertyValue('--surface-chrome').trim(),
        painted: of('svg#shape path', 'fill') || of('div#shape > #end', 'backgroundColor') || of(${js(tid('desk-chat'))}, 'backgroundColor') || getComputedStyle(root).backgroundColor,
        edge: of('svg#shape path', 'stroke') || of('div#shape > #end', 'borderBottomColor'),
        opening: of('#opening', 'backgroundColor'),
        card: of(${js(tid('settings-card'))}, 'backgroundColor'),
      };
      for (const part of ['painted', 'opening']) if (now[part] === 'rgba(0, 0, 0, 0)') now[part] = '';
      if (JSON.stringify(now) !== JSON.stringify(all.frames.at(-1))) all.frames.push(now);
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})()`;

/** From now on every page of the app waits before its first line until `RECORD` is in it. Ends with `close()`. */
async function recordFromTheStart(port) {
  let browser = null;
  for (const until = Date.now() + 45000; !browser; await sleep(5)) {
    if (Date.now() > until) throw new Error('the browser of the app never came');
    browser = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => null);
  }
  const socket = new WebSocket(browser.webSocketDebuggerUrl);
  await new Promise((done, failed) => { socket.onopen = done; socket.onerror = () => failed(new Error('no way into the browser of the app')); });
  let id = 0;
  const send = (method, params = {}, sessionId = undefined) => socket.send(js({ id: ++id, method, params, sessionId }));
  socket.onmessage = ({ data }) => {
    const { method, params } = JSON.parse(data);
    if (method !== 'Target.attachedToTarget') return;
    if (params.targetInfo.type === 'page') {
      send('Page.enable', {}, params.sessionId);
      send('Page.addScriptToEvaluateOnNewDocument', { source: RECORD }, params.sessionId);
      send('Runtime.evaluate', { expression: RECORD }, params.sessionId);
    }
    send('Runtime.runIfWaitingForDebugger', {}, params.sessionId);
  };
  send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  return socket;
}
const recorded = (page) => page.evaluate('window.__theme');
const recordAgain = (page) => page.evaluate('void (window.__theme.frames = [])');
/** Is all that is drawn in this frame of one theme? `look`: ROOT, PANEL or SHAPE. */
const isDrawn = (theme, look) => (frame) => [
  [frame.chrome, TOKENS[theme]['--surface-chrome']], [frame.painted, rgb(theme, look.surface)], [frame.edge, look.edge && rgb(theme, look.edge)],
  [frame.opening, rgb(theme, '--surface-chrome')], [frame.card, rgb(theme, '--surface-card')],
].every(([drawn, wanted]) => drawn === '' || drawn === wanted);
/** The same, and the browser has that theme too: while a new theme waits for its flow the page still shows the old one. */
const isAll = (theme, look) => (frame) => frame.theme === theme && isDrawn(theme, look)(frame);

/** Every frame since the page began, or since `recordAgain`, has the theme, and there was one with something in it. */
async function onlyEver(theme, page, look, name) {
  const { isFromStart, frames } = await recorded(page);
  const bad = frames.filter((frame) => !isAll(theme, look)(frame));
  check(name, isFromStart && bad.length === 0 && frames.some((frame) => frame.painted), isFromStart ? js(bad.length ? bad : frames) : 'its first frames came before the recorder');
}

/** What of the page is not as `theme` has it: the media query, the tokens, and the colours that are really painted. */
async function wrong(page, theme, look) {
  const bad = await page.evaluate(`(() => {
    const probe = document.body.appendChild(document.createElement('i'));
    const rgb = (value) => { probe.style.color = ''; probe.style.color = value; return getComputedStyle(probe).color; };
    const bad = [];
    for (const [name, value] of Object.entries(${js(TOKENS[theme])})) if (rgb('var(' + name + ')') !== rgb(value)) bad.push(name + ' ' + rgb('var(' + name + ')') + ' for ' + value);
    probe.remove();
    return bad;
  })()`);
  const frame = (await recorded(page)).frames.at(-1);
  if (!frame?.painted || !isAll(theme, look)(frame)) bad.push(`drawn ${js(frame ?? null)} for ${look.surface} ${rgb(theme, look.surface)}${look.edge ? ` and ${look.edge} ${rgb(theme, look.edge)}` : ''}`);
  return bad;
}

/** Every window of the app: [name, page, where it stands]. */
async function openAll({ port, main }) {
  await waitFor(main, 'window.__mc?.useStore?.getState?.().ready === true', 45000, 'the app');
  await waitFor(main, `!document.getElementById('opening')`, 15000, 'the end of the start screen');
  await main.evaluate(`window.__mc.detach.detachKey('grid:goes', 'menu')`);
  await pageOf(port, 'detached=');
  // The desktop panels stay away from a display with unimux at its top, from a program that fills the screen and from a locked
  // computer.
  for (const { label } of await bridgeCall(main.evaluate, 'windows')) await bridgeCall(main.evaluate, 'window', { action: 'setBounds', label, x: 0, y: 240, width: 1000, height: 700 });
  await bridgeCall(main.evaluate, 'desk', { sky: { top: true, mine: false, idle: PAUSE_MS } });
  await desktop.ask('come');
  await bridgeCall(main.evaluate, 'desk', { hold: { dock: VIEWS.dock.agents, island: VIEWS.island.rest } });
  await bridgeCall(main.evaluate, 'desk', { chat: true });
  const detached = await pageOf(port, 'detached=');
  await waitFor(detached, 'window.__mc?.useStore?.getState?.().ready === true', 30000, 'the window of its own');
  const [dock, island, chat] = [await pageOf(port, 'desk-dock.html'), await pageOf(port, 'desk-island.html'), await pageOf(port, 'desk-chat.html')];
  await waitFor(dock, `!!document.querySelector('svg#shape path')?.getAttribute('d')`, 15000, 'the dock on the desktop');
  await waitFor(island, `document.querySelector('div#shape > #end')?.getBoundingClientRect().height > 0`, 15000, 'the island on the desktop');
  await waitFor(chat, `!!document.querySelector(${js(tid('desk-chat'))})`, 15000, 'the small chat');
  await main.evaluate(`document.querySelector(${js(tid('rail-settings'))}).click()`);
  await waitFor(main, `!!document.querySelector(${js(tid('settings-section-appearance'))})`, 15000, 'the settings');
  await main.evaluate(`document.querySelector(${js(tid('settings-section-appearance'))}).click()`);
  await waitFor(main, `!!document.querySelector(${js(tid('settings-theme'))})`, 15000, 'the choice of the theme');
  return [['main', main, ROOT], ['detached', detached, ROOT], ['dock', dock, SHAPE], ['island', island, SHAPE], ['chat', chat, PANEL]];
}

/** After `openAll`: no window had the other theme in any frame so far; those of the main window have the start and the settings in them. */
async function neverOther(theme, windows, when) {
  for (const [name, page, look] of windows) await onlyEver(theme, page, look, `${when}: ${name} is ${theme} from its first frame on`);
  const { frames } = await recorded(windows[0][1]);
  check(`${when}: the settings are ${theme} from their first frame on`, frames.some((frame) => frame.card) && frames.every((frame) => ['', rgb(theme, '--surface-card')].includes(frame.card)), js(frames.map((frame) => frame.card)));
}
async function allAre(theme, { main }, windows, when) {
  for (const [name, page, look] of windows) {
    const bad = await wrong(page, theme, look);
    check(`${when}: ${name} is ${theme}`, bad.length === 0, bad.join(', '));
    writeFileSync(join(shots, `theme-${name}-${theme}.png`), await picture(page));
  }
  const scheme = await main.evaluate('getComputedStyle(document.documentElement).colorScheme');
  check(`${when}: the settings are ${theme}`, (await recorded(main)).frames.at(-1)?.card === rgb(theme, '--surface-card'), js((await recorded(main)).frames.at(-1)));
  check(`${when}: fields and scrollbars of the browser are ${theme}`, scheme.split(' ').includes(theme), scheme);
  await behind(theme, main, when);
}
/**
 * The two grounds behind a page: of the browser, for a page that is slow, and of the window, for its edge while it grows. The small
 * chat has none of its own.
 */
async function behind(theme, main, when) {
  const all = await bridgeCall(main.evaluate, 'theme');
  const chrome = TOKENS[theme]['--surface-chrome'];
  const grounds = (label) => (label === 'desk-chat' ? ['transparent', null] : [chrome, chrome]);
  const bad = Object.entries(all).filter(([label, look]) => look.theme !== theme || js([look.behind, look.ground]) !== js(grounds(label)));
  check(`${when}: behind the pages it is ${theme} too`, bad.length === 0 && 'main' in all, js(bad));
}
/** The start screen, in the frames of the page and in a picture that is taken as early as the script can. */
async function startScreen(theme, { main }) {
  const file = await picture(main);
  writeFileSync(join(shots, `theme-start-${theme}.png`), file);
  const shown = hex(pixel(decodePng(file), 3, 3));
  // The start screen may just be fading: a step nobody can see, but never the other theme.
  const levels = (colour) => colour.match(/[0-9a-f]{2}/gi).map((part) => parseInt(part, 16));
  const chrome = levels(TOKENS[theme]['--surface-chrome']);
  check(`the first picture of the main window is ${theme}`, levels(shown).every((level, i) => Math.abs(level - chrome[i]) <= 8), shown);
  await waitFor(main, 'window.__mc?.useStore?.getState?.().ready === true', 45000, 'the app');
  await waitFor(main, `!document.getElementById('opening')`, 15000, 'the end of the start screen');
  const { isFromStart, frames } = await recorded(main);
  const seen = frames.map((frame) => frame.opening).filter(Boolean);
  check(`the start screen was there and is ${theme}`, isFromStart && seen.length > 0 && seen.every((color) => color === rgb(theme, '--surface-chrome')), js({ isFromStart, seen }));
}
/** The windows of the user change their size, step by step, until `stop()`. */
function resize({ main }) {
  let isOn = true;
  const done = (async () => {
    const windows = (await bridgeCall(main.evaluate, 'windows')).map((window) => window.label);
    for (let step = 0; isOn || step % 20; step++) {
      for (const label of windows) await bridgeCall(main.evaluate, 'window', { action: 'setBounds', label, width: 1000 + 20 * (step % 20), height: 700 + 10 * (step % 20), settle: false });
      await sleep(16);
    }
  })();
  return () => { isOn = false; return done; };
}
const choose = (main, theme) => main.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, appearance: { ...s.settings.appearance, theme: ${js(theme)} } } })), 0`);
/** The new theme is over the whole of the page. */
const isThere = (theme) => `!document.documentElement.classList.contains('is-theme-flowing') && getComputedStyle(document.documentElement).getPropertyValue('--surface-chrome').trim() === ${js(TOKENS[theme]['--surface-chrome'])}`;
const FOLLOWS_MS = 1200;
/** All windows are in `theme`, from now on at the latest after `FOLLOWS_MS`. */
async function follow(theme, windows, when) {
  const from = Date.now();
  await Promise.all(windows.map(([name, page]) => waitFor(page, isThere(theme), 5000, `${name} in ${theme}`).catch((e) => check(e.message, false))));
  const took = Date.now() - from;
  check(`${when}: every window is ${theme} within ${FOLLOWS_MS} ms (${took})`, took <= FOLLOWS_MS);
}
/** The frames since `recordAgain`: the old theme, then the new one; `isAtOnce`: with the browser in the same frame. */
async function oneStep(from, to, [name, page, look], when, isAtOnce) {
  const { frames } = await recorded(page);
  const is = isAtOnce ? isAll : isDrawn;
  const at = frames.findIndex(is(to, look));
  check(`${when}: ${name} goes from ${from} to ${to} ${isAtOnce ? 'at once' : 'in one step'}`, at > 0 && frames.slice(0, at).every(is(from, look)) && frames.slice(at).every(is(to, look)), js(frames));
}
const flows = (page) => page.evaluate(`performance.getEntriesByName('theme-flow').length`);
const isOfApp = (name) => ['main', 'detached'].includes(name);
const has = (theme) => `matchMedia('(prefers-color-scheme: light)').matches === ${theme === 'light'}`;

async function light() {
  const app = await start('light');
  await startScreen('light', app);
  const windows = await openAll(app);
  await neverOther('light', windows, 'a start in light');
  await allAre('light', app, windows, 'after the start');

  const stopResize = resize(app);
  for (const [, page] of windows) await recordAgain(page);
  await sleep(100);
  await app.main.evaluate(`document.querySelectorAll(${js(`${tid('settings-theme')} [role="radio"]`)})[2].click()`);
  await follow('dark', windows, 'the choice');
  await sleep(300);
  await stopResize();
  for (const window of windows) await oneStep('light', 'dark', window, 'the choice', !isOfApp(window[0]));
  await allAre('dark', app, windows, 'after the choice');
  const { snapshot } = await bridgeCall(app.main.evaluate, 'state');
  check('the choice is saved', snapshot.state.settings.appearance?.theme === 'dark', js(snapshot.state.settings.appearance ?? null));

  // Faster than one flow takes: the last choice wins, and no frame has a bit of each theme.
  for (const [, page] of windows) await recordAgain(page);
  for (const theme of ['light', 'dark', 'light']) { await choose(app.main, theme); await sleep(120); }
  await follow('light', windows, 'three fast changes');
  await sleep(300);
  for (const [name, page, look] of windows) {
    const { frames } = await recorded(page);
    check(`three fast changes: ${name} is never mixed and ends in light`, frames.every((frame) => isDrawn('light', look)(frame) || isDrawn('dark', look)(frame)) && isAll('light', look)(frames.at(-1)), js(frames));
  }

  // Not after the first choice: a window that changes its size ends its flow.
  for (const [name, page] of windows) check(`the new theme ${isOfApp(name) ? 'flows over' : 'does not flow over'} ${name}`, (await flows(page) > 0) === isOfApp(name));

  await app.main.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const before = await flows(app.main);
  await recordAgain(app.main);
  await sleep(100);
  await choose(app.main, 'dark');
  await follow('dark', windows, 'with reduced motion');
  await oneStep('light', 'dark', windows[0], 'with reduced motion', true);
  check('with reduced motion nothing flows', await flows(app.main) === before);
  await app.main.send('Emulation.setEmulatedMedia', { features: [] });

  await bridgeCall(app.main.evaluate, 'window', { action: 'sysMinimize' });
  await choose(app.main, 'light');
  await waitFor(app.main, isThere('light'), 5000, 'the minimized window in light').catch((e) => check(e.message, false));
  check('the window is minimized', (await bridgeCall(app.main.evaluate, 'windows')).find((window) => window.label === 'main')?.minimized === true);
  await behind('light', app.main, 'minimized');
  await recordAgain(app.main);
  await bridgeCall(app.main.evaluate, 'window', { action: 'sysRestore' });
  await waitFor(app.main, 'window.__theme.frames.length > 0', 5000, 'a frame of the window that came back').catch((e) => check(e.message, false));
  await onlyEver('light', app.main, ROOT, 'the window that comes back is light from its first frame on');
  await allAre('light', app, windows, 'after it came back');

  // A page that loads again never has the other theme, also not in its first frame.
  await app.main.send('Page.enable');
  await app.main.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__first = ${has('light')}; window.__changes = 0; matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => window.__changes++);` });
  await app.main.send('Page.reload');
  await waitFor(app.main, 'window.__first !== undefined && window.__mc?.useStore?.getState?.().ready === true', 45000, 'the page again');
  check('a page that loads again is light from its first line', await app.main.evaluate('window.__first && window.__changes === 0'));
  await onlyEver('light', app.main, ROOT, 'and in every frame');
  for (const [name, page] of windows) if (name !== 'main') page.close();
  await end(app);
}

async function dark() {
  const app = await start('dark');
  await startScreen('dark', app);
  const windows = await openAll(app);
  await neverOther('dark', windows, 'a start in dark');
  await allAre('dark', app, windows, 'a start in dark');

  const asked = (() => {
    try {
      const answer = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      return /0x0\b/.test(answer) ? 'dark' : 'light';
    } catch { return 'light'; }
  })();
  // Away from it first, so that following the system is a change in any case.
  await choose(app.main, other(asked));
  await waitFor(app.main, has(other(asked)), 5000, `the theme ${other(asked)}`).catch((e) => check(e.message, false));
  await choose(app.main, 'system');
  await waitFor(app.main, has(asked), 5000, 'the theme of the system').then(() => check(`System is ${asked}, as Windows has it`, true), (e) => check(e.message, false));
  await behind(asked, app.main, 'System');
  for (const [name, page] of windows) if (name !== 'main') page.close();
  await end(app);
}

/** What `page` shows from now on, frame by frame as it goes to the screen; small, so that none is left out. */
async function film(page) {
  const frames = [];
  page.onEvent(({ method, params }) => {
    if (method !== 'Page.screencastFrame') return;
    frames.push(params.data);
    void page.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined);
  });
  await page.send('Page.startScreencast', { format: 'png', everyNthFrame: 1, maxWidth: 240, maxHeight: 240 });
  return { take: () => frames.splice(0).map((data) => themesOf(Buffer.from(data, 'base64'))), stop: () => page.send('Page.stopScreencast') };
}
/** Which theme stands where in a picture of a window with four terminals. Nobody touched it, so a flow begins top left and ends bottom right. */
function themesOf(png) {
  const img = decodePng(png);
  const at = (x, y) => (pixel(img, Math.min(img.width - 1, Math.round(img.width * x)), Math.min(img.height - 1, Math.round(img.height * y)))[1] > 127 ? 'light' : 'dark');
  return { first: at(.5, .008), terminals: [at(.3, .3), at(.8, .3), at(.3, .8), at(.8, .8)], last: at(1, 1) };
}
const isWhole = (theme) => ({ first, terminals, last }) => [first, ...terminals, last].every((drawn) => drawn === theme);

async function detached() {
  const app = await start('dark', { side: 2, isRecorded: false });
  await waitFor(app.main, 'window.__mc?.useStore?.getState?.().ready === true', 45000, 'the app');
  await waitFor(app.main, `!document.getElementById('opening')`, 15000, 'the end of the start screen');
  await app.main.evaluate(`window.__mc.detach.detachKey('grid:goes', 'menu')`);
  const page = await pageOf(app.port, 'detached=');
  await waitFor(page, `window.__mc?.useStore?.getState?.().ready === true && document.querySelectorAll('.xterm-screen').length === 4`, 30000, 'the window of its own');
  await sleep(2500);

  const watched = await film(page);
  let isFilmed = true;
  const early = [];
  for (let i = 0; i < 10; i++) {
    const [from, to] = i % 2 ? ['light', 'dark'] : ['dark', 'light'];
    watched.take();
    await choose(app.main, to);
    await sleep(1000);
    const frames = watched.take();
    const begins = frames.findIndex((frame) => !isWhole(from)(frame));
    // The circle comes to the last corner when all the rest is new.
    if (frames.some((frame) => frame.last === to && !isWhole(to)(frame)) || (begins >= 0 && frames.slice(begins).some(isWhole(from)))) early.push(i);
    isFilmed &&= frames.some((frame) => frame.first === to && frame.last === from) && !!frames.at(-1) && isWhole(to)(frames.at(-1));
  }
  check('a window of its own: ten flows are filmed, each to its end', isFilmed);
  check('a window of its own never shows the new theme before its circle', early.length === 0, `changes ${early.join(', ')}`);
  await watched.stop();

  /** The page, the browser's own fields and the terminals, in a picture taken now. */
  const allNew = async (theme, when) => {
    await waitFor(page, isThere(theme), 5000, `${when}: ${theme}`).catch((e) => check(e.message, false));
    await sleep(200);
    const shown = themesOf(await picture(page));
    const scheme = await page.evaluate('getComputedStyle(document.documentElement).colorScheme');
    check(`${when}: the window is ${theme}, all of it`, isWhole(theme)(shown) && scheme.split(' ').includes(theme), js({ shown, scheme }));
  };
  const own = (await bridgeCall(app.main.evaluate, 'windows')).map((window) => window.label).find((label) => label.startsWith('detached'));
  let now = 'dark';
  const turn = async () => { now = other(now); await choose(app.main, now); };
  const refusals = { 'a flow that is refused': `() => { throw new Error('refused'); }`, 'a flow that is skipped at once': '(change) => { const flow = real(change); flow.skipTransition(); return flow; }' };
  for (const [when, how] of Object.entries(refusals)) {
    await page.evaluate(`void (() => { const real = Document.prototype.startViewTransition.bind(document); document.startViewTransition = ${how}; })()`);
    await turn();
    await allNew(now, when);
  }
  await page.evaluate('void delete document.startViewTransition');
  for (const ms of [30, 150, 400]) {
    await turn();
    await sleep(ms);
    await turn();
    await sleep(ms);
    await turn();
    await allNew(now, `three changes ${ms} ms apart`);
    await turn();
    await sleep(ms);
    await bridgeCall(app.main.evaluate, 'window', { action: 'sysMinimize', label: own });
    await waitFor(page, isThere(now), 5000, `the window minimized ${ms} ms after a change in ${now}`).catch((e) => check(e.message, false));
    await bridgeCall(app.main.evaluate, 'window', { action: 'sysRestore', label: own });
    await allNew(now, `minimized ${ms} ms after a change`);
  }
  page.close();
  await end(app);
}

try {
  await light();
  await dark();
  await detached();
} catch (error) {
  failed = true;
  console.log(`ERROR ${error.stack ?? error}`);
} finally {
  await stop();
  await sleep(500);
  removeScratch(scratch);
}
console.log(failed ? 'FAILED' : 'OK');
process.exit(failed ? 1 : 0);
