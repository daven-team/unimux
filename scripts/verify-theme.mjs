// The theme in the real app (check build, scratch data and home; Windows; about a minute): every window has the colours of the
// theme the user chose, from its first picture on, and all of them change together. The app runs on a Win32 desktop of its own
// (own-desktop.mjs), so nothing shows up where somebody works.
//   A. A start in light: the start screen, then the main window, the settings, a window of its own, the dock, the island and the
//      small chat. The user picks Dark in the settings: all of them follow at once and no frame mixes the two themes. A change
//      while the window is minimized, and a page that loads again.
//   B. A start in dark, then the theme of the system.
// The colours come from tokens.css, those behind the pages from the browser itself (`theme` of the test bridge). The native menus
// of the dock and the icon next to the clock are not looked at: they open only where somebody works.
// Pictures: theme-<window>-<theme>.png in the shots folder.
//
//   npm run build:check && node scripts/verify-theme.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { decodePng, pixel } from './caption-lib.mjs';
import { OwnDesktop } from './own-desktop.mjs';
import { bridgeCall, ensureShots } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import { TOKENS_CSS } from './tokens-lib.mjs';

if (process.platform !== 'win32') throw new Error('verify-theme is Windows only');
const js = JSON.stringify;
const shots = ensureShots();
let failed = false;
const check = (name, ok, detail = '') => { failed ||= !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` - ${detail}` : ''}`); };

/** The colours each window is asked for, per theme. */
const NAMES = ['--surface-chrome', '--surface-card', '--surface-field', '--border-subtle', '--text-primary', '--text-secondary', '--accent'];
const [darkCss, lightCss] = readFileSync(TOKENS_CSS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('(prefers-color-scheme: light)');
if (!lightCss) throw new Error('tokens.css has no light colours');
const TOKENS = Object.fromEntries([['dark', darkCss], ['light', lightCss]].map(([theme, css]) => [theme,
  Object.fromEntries(NAMES.map((name) => [name, new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css)?.[1].trim()]))]));
const other = (theme) => (theme === 'light' ? 'dark' : 'light');
const VIEWS = JSON.parse(readFileSync(join(import.meta.dirname, '../test/fixtures/desk-views.json'), 'utf8'));

const scratch = mkdtempSync(join(tmpdir(), 'unimux-theme-'));
const project = join(scratch, 'project');
mkdirSync(project, { recursive: true });
let child = null;
let desktop = null;

/** Starts the app with `theme` saved and takes its page as early as it is there. */
async function start(theme) {
  const dataDir = join(scratch, `data-${theme}`);
  mkdirSync(dataDir, { recursive: true });
  const grid = (id) => ({ id, name: id, layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: `cell-${id}`, profileId: 'shell' }] });
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: 'p', settings: { language: 'en', appMode: 'cli', agentModeIntroDismissed: true, appearance: { theme } },
    projects: [{ id: 'p', name: 'theme', path: project, color: '#3b82f6', archive: [], activeTabId: 'stays', tabs: [grid('stays'), grid('goes')] }],
  }));
  const port = await freePort();
  desktop = new OwnDesktop();
  child = launchApp({ dataDir, scratch, port, offscreen: false, extraEnv: noPrograms(), ownDesktop: desktop.spawn });
  for (let i = 0; i < 2000; i++) {
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    if (pages.some((page) => page.url.includes('tauri.localhost'))) break;
    await sleep(10);
  }
  return { port, main: await connectPage(port, { timeoutMs: 45000 }) };
}
async function stop() {
  desktop?.close();
  if (child && await waitExit(child, 5000) === null) killTree(child);
  child = desktop = null;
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

/** What of the page is not as `theme` has it: the media query, the tokens, and the colour that is really painted (`painted`: its CSS value). */
const wrong = (page, theme, painted) => page.evaluate(`(() => {
  const probe = document.body.appendChild(document.createElement('i'));
  const rgb = (value) => { probe.style.color = ''; probe.style.color = value; return getComputedStyle(probe).color; };
  const bad = matchMedia('(prefers-color-scheme: light)').matches === ${theme === 'light'} ? [] : ['the media query'];
  for (const [name, value] of Object.entries(${js(TOKENS[theme])})) if (rgb('var(' + name + ')') !== rgb(value)) bad.push(name + ' ' + rgb('var(' + name + ')') + ' for ' + value);
  const chrome = rgb(${js(TOKENS[theme]['--surface-chrome'])});
  probe.remove();
  const drawn = ${painted};
  if (drawn !== chrome) bad.push('painted ' + drawn + ' for ' + chrome);
  return bad;
})()`);

/** Notes, frame by frame, which theme the media query and the colours have, until `window.__themes` is read. */
const WATCH = `(() => {
  window.__themes = [];
  const look = () => {
    const now = (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') + ' ' + getComputedStyle(document.documentElement).getPropertyValue('--surface-chrome').trim();
    if (window.__themes.at(-1) !== now) window.__themes.push(now);
    requestAnimationFrame(look);
  };
  look();
})()`;

const ROOT = `getComputedStyle(document.documentElement).backgroundColor`;
const SHAPE = `getComputedStyle(document.querySelector('#shape path')).fill`;
const CHAT = `getComputedStyle(document.querySelector(${js(tid('desk-chat'))})).backgroundColor`;

/** Every window of the app: [name, page, what is painted in the chrome colour]. */
async function openAll({ port, main }) {
  await waitFor(main, 'window.__mc?.useStore?.getState?.().ready === true', 45000, 'the app');
  await waitFor(main, `!document.getElementById('opening')`, 15000, 'the end of the start screen');
  await main.evaluate(`window.__mc.detach.detachKey('grid:goes', 'menu')`);
  // The desktop panels stay away from a program that fills the screen and from a locked computer.
  await bridgeCall(main.evaluate, 'desk', { sky: { top: true, mine: false } });
  await desktop.ask('come');
  await bridgeCall(main.evaluate, 'desk', { hold: { dock: VIEWS.dock.agents, island: VIEWS.island.rest } });
  await bridgeCall(main.evaluate, 'desk', { chat: true });
  const detached = await pageOf(port, 'detached=');
  // As early as the script can look: its first picture.
  const first = decodePng(await picture(detached));
  await waitFor(detached, 'window.__mc?.useStore?.getState?.().ready === true', 30000, 'the window of its own');
  const [dock, island, chat] = [await pageOf(port, 'desk-dock.html'), await pageOf(port, 'desk-island.html'), await pageOf(port, 'desk-chat.html')];
  for (const page of [dock, island]) await waitFor(page, `!!document.querySelector('#shape path')?.getAttribute('d')`, 15000, 'the panel on the desktop');
  await waitFor(chat, `!!document.querySelector(${js(tid('desk-chat'))})`, 15000, 'the small chat');
  await main.evaluate(`document.querySelector(${js(tid('titlebar-settings'))}).click()`);
  await waitFor(main, `!!document.querySelector(${js(tid('settings-section-appearance'))})`, 15000, 'the settings');
  await main.evaluate(`document.querySelector(${js(tid('settings-section-appearance'))}).click()`);
  await waitFor(main, `!!document.querySelector(${js(tid('settings-theme'))})`, 15000, 'the choice of the theme');
  return { first, windows: [['main', main, ROOT], ['detached', detached, ROOT], ['dock', dock, SHAPE], ['island', island, SHAPE], ['chat', chat, CHAT]] };
}

async function allAre(theme, { main }, windows, when) {
  for (const [name, page, painted] of windows) {
    const bad = await wrong(page, theme, painted);
    check(`${when}: ${name} is ${theme}`, bad.length === 0, bad.join(', '));
    writeFileSync(join(shots, `theme-${name}-${theme}.png`), await picture(page));
  }
  const card = `getComputedStyle(document.querySelector(${js(tid('settings-card'))})).backgroundColor`;
  const scheme = await main.evaluate(`[${card}, getComputedStyle(document.documentElement).colorScheme]`);
  const wanted = await main.evaluate(`(() => { const i = document.body.appendChild(document.createElement('i')); i.style.color = ${js(TOKENS[theme]['--surface-card'])}; const c = getComputedStyle(i).color; i.remove(); return c; })()`);
  check(`${when}: the settings are ${theme}`, scheme[0] === wanted, `${scheme[0]} for ${wanted}`);
  check(`${when}: fields and scrollbars of the browser are ${theme}`, scheme[1].split(' ').includes(theme), scheme[1]);
  await behind(theme, main, when);
}
/** The colour behind the pages, which a resize or a slow page shows. */
async function behind(theme, main, when) {
  const all = await bridgeCall(main.evaluate, 'theme');
  const chrome = TOKENS[theme]['--surface-chrome'];
  const bad = Object.entries(all).filter(([label, look]) => look.theme !== theme || look.behind !== (label === 'desk-chat' ? 'transparent' : chrome));
  check(`${when}: behind the pages it is ${theme} too`, bad.length === 0 && Object.keys(all).length >= 1, js(bad));
}
/** The start screen while the logo is alone: the corner of the picture is the window's own colour. */
async function startScreen(theme, { main }) {
  const isThere = await main.evaluate(`new Promise((done) => { const at = Date.now(); const look = () => window.__MC_OPENING__?.since !== undefined ? done(true) : Date.now() - at > 5000 ? done(false) : setTimeout(look, 5); look(); })`).catch(() => false);
  const file = await picture(main);
  writeFileSync(join(shots, `theme-start-${theme}.png`), file);
  const shown = hex(pixel(decodePng(file), 3, 3));
  check(`the first picture of the main window is ${theme}`, shown === TOKENS[theme]['--surface-chrome'], `${shown}${isThere ? '' : ', the logo was not seen'}`);
}
const choose = (main, theme) => main.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, appearance: { ...s.settings.appearance, theme: ${js(theme)} } } })), 0`);
const has = (theme) => `matchMedia('(prefers-color-scheme: light)').matches === ${theme === 'light'}`;

async function light() {
  const app = await start('light');
  await startScreen('light', app);
  const { first, windows } = await openAll(app);
  check('the first picture of a window of its own is light', hex(pixel(first, 3, 3)) === TOKENS.light['--surface-chrome'], hex(pixel(first, 3, 3)));
  await allAre('light', app, windows, 'after the start');

  for (const [, page] of windows) await page.evaluate(WATCH);
  await app.main.evaluate(`document.querySelectorAll(${js(`${tid('settings-theme')} [role="radio"]`)})[2].click()`);
  const from = Date.now();
  for (const [name, page] of windows) await waitFor(page, has('dark'), 5000, `${name} in dark`).catch((e) => check(e.message, false));
  console.log(`     all windows follow within ${Date.now() - from} ms`);
  await sleep(300);
  for (const [name, page] of windows) {
    const seen = await page.evaluate('window.__themes');
    check(`${name} goes from light to dark in one step`, seen.length === 2 && seen[0].startsWith('light') && seen[1].startsWith('dark') && seen[0].slice(6) !== seen[1].slice(5), js(seen));
  }
  await allAre('dark', app, windows, 'after the choice');
  const { snapshot } = await bridgeCall(app.main.evaluate, 'state');
  check('the choice is saved', snapshot.state.settings.appearance?.theme === 'dark', js(snapshot.state.settings.appearance ?? null));

  await bridgeCall(app.main.evaluate, 'window', { action: 'sysMinimize' });
  await choose(app.main, 'light');
  await waitFor(app.main, has('light'), 5000, 'the minimized window in light').catch((e) => check(e.message, false));
  await behind('light', app.main, 'minimized');
  await bridgeCall(app.main.evaluate, 'window', { action: 'sysRestore' });
  await allAre('light', app, windows, 'after it came back');

  // A page that loads again never has the other theme, also not in its first frame.
  await app.main.send('Page.enable');
  await app.main.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__first = ${has('light')}; window.__changes = 0; matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => window.__changes++);` });
  await app.main.send('Page.reload');
  await waitFor(app.main, 'window.__first !== undefined && window.__mc?.useStore?.getState?.().ready === true', 45000, 'the page again');
  check('a page that loads again is light from its first line', await app.main.evaluate('window.__first && window.__changes === 0'));
  for (const [name, page] of windows) if (name !== 'main') page.close();
  await end(app);
}

async function dark() {
  const app = await start('dark');
  await startScreen('dark', app);
  await waitFor(app.main, 'window.__mc?.useStore?.getState?.().ready === true', 45000, 'the app');
  const bad = await wrong(app.main, 'dark', ROOT);
  check('a start in dark: main is dark', bad.length === 0, bad.join(', '));
  await behind('dark', app.main, 'a start in dark');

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
  await end(app);
}

try {
  await light();
  await dark();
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
