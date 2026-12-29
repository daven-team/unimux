// The start screen in the real app (check build, off screen, scratch data and home, MC_OPENING=1; 1.3.0): the logo with its name and
// four faces, half way and the app, with a grid of 16 terminals behind it. The animations run slowly for the pictures and at full
// speed for the times.
//   A. Nothing of the app shows, half way (the app has the pointer while the logo still flies), the app; nothing is left in the page.
//   B. The times: the window comes up before the page has loaded, the logo is no flash, from ready to usable, the longest frame. With
//      a key early on the app comes as soon as it can, and a click on the way ends the start and opens what it hit.
//   C. The window goes to the background while the logo is up: nothing is left for when it comes back.
//   D. A start with --background and an off-screen run without the switch have no start screen.
// Pictures: opening-1-logo.png, opening-2-half.png, opening-3-app.png in the shots folder.
//
//   npm run build:check && node scripts/verify-opening.mjs
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { bridgeCall, ensureShots } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

if (process.platform !== 'win32') throw new Error('verify-opening is Windows only');
const js = JSON.stringify;
const SLOW = 0.15;
const shots = ensureShots();
let failed = false;
const check = (name, ok, detail = '') => { failed ||= !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`); };

const scratch = mkdtempSync(join(tmpdir(), 'unimux-opening-'));
const dataDir = join(scratch, 'data');
mkdirSync(dataDir, { recursive: true });
const areas = Array.from({ length: 16 }, (_, i) => ({ col: i % 4, row: Math.floor(i / 4), colSpan: 1, rowSpan: 1 }));
writeFileSync(join(dataDir, 'state.json'), js({
  version: 1, activeProjectId: 'p', settings: { language: 'en', appMode: 'cli', agentModeIntroDismissed: true },
  projects: [{ id: 'p', name: 'opening', path: scratch, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
    id: 't', name: 'Main', layout: { cols: 4, rows: 4, areas }, cells: areas.map((_, i) => ({ id: `cell-${i}`, profileId: 'shell' })),
  }] }],
}));
writeFileSync(join(dataDir, 'desk.json'), js({ version: 1, background: true }));

const SCREEN = `document.getElementById('opening')`;
const mark = (name) => `performance.getEntriesByName(${js(`opening-${name}`)})[0]?.startTime`;
let child = null;

/** Starts the app and takes its page as early as it is there. */
async function start({ opening = true, args = [] } = {}) {
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port, args, extraEnv: { ...noPrograms(), ...(opening ? { MC_OPENING: '1' } : {}) } });
  for (let i = 0; i < 2000; i++) {
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    if (pages.some((page) => page.url.includes('tauri.localhost'))) break;
    await sleep(10);
  }
  return connectPage(port, { timeoutMs: 45000 });
}
async function end(page) {
  page.close();
  killTree(child);
  await waitExit(child, 10000);
  await sleep(1000);
}
/** A start whose app is still covered when the script gets to it. */
async function startWithLogo() {
  for (let i = 0; i < 4; i++) {
    const page = await start();
    // The page may still be on its way when the script takes it: what was asked of the one before is asked again.
    const look = () => page.evaluate(`new Promise((done) => { const at = Date.now(); const look = () => ${SCREEN} && ${mark('logo')} || Date.now() - at > 3000 ? done() : setTimeout(look, 5); look(); })`);
    await look().catch(() => sleep(20).then(look));
    if (await page.evaluate(`!!${SCREEN} && !(${mark('uncover')})`)) return page;
    await end(page);
  }
  throw new Error('the logo was gone before the script could look at it, four times');
}
const ready = (page) => waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 45000, 'the app');
async function shoot(page, name) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, `opening-${name}.png`), Buffer.from(data, 'base64'));
}
/** Which of a few places all over the window are covered by the start screen, 0 to 1. */
const covered = (page) => page.evaluate(`(() => { const at = [.02, .25, .5, .75, .98].flatMap((x) => [.1, .5, .9].map((y) => [x * innerWidth, y * innerHeight]));
  return at.filter(([x, y]) => document.elementFromPoint(x, y)?.closest('#opening')).length / at.length; })()`);

async function pictures() {
  const page = await startWithLogo();
  await page.send('Animation.enable');
  await page.send('Animation.setPlaybackRate', { playbackRate: SLOW });
  check('nothing of the app shows', await covered(page) === 1);
  await waitFor(page, `document.querySelectorAll('#opening > div:first-child img').length === 4 && [...document.querySelectorAll('#opening > div:first-child img')].every((image) => image.naturalWidth > 0)`, 5000, 'four faces')
    .then(() => check('four faces have their pictures', true), () => check('four faces have their pictures', false));
  // The logo goes when its time is over, however slowly the others come: so they stand at once where they are after 700 ms.
  await page.evaluate(`document.getAnimations().forEach((move) => { if (!${mark('uncover')}) { move.pause(); move.currentTime = 700; } })`);
  await shoot(page, '1-logo');
  await waitFor(page, `performance.now() - ${mark('uncover')} > ${210 / SLOW}`, 20000, 'the app coming in');
  await shoot(page, '2-half');
  check('the app has the pointer while the logo still flies', await page.evaluate(`!!${SCREEN}`) && await covered(page) === 0);
  const at = await page.evaluate(`(() => { const r = document.querySelector(${js(tid('brand-trigger'))}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  check('a click half way ends the start and opens what it hit', await page.evaluate(`!!document.querySelector(${js(tid('context-menu'))}) && !${SCREEN}`));
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Animation.setPlaybackRate', { playbackRate: 1 });
  check('the keyboard works too', await page.evaluate(`!document.querySelector(${js(tid('context-menu'))})`));
  const left = await page.evaluate(`[${js(tid('brand-mark'))} + ' img', '.rail', '.side-panel', '.titlebar', '.statusbar', ${js(tid('app-main'))}, ${js(tid('tool-strip'))}].flatMap((name) => {
    const el = document.querySelector(name); const css = el && getComputedStyle(el);
    return !el || css.opacity === '1' && css.transform === 'none' && el.getAnimations().length === 0 ? [] : [name + ' ' + css.opacity + ' ' + css.transform]; })`);
  check('nothing of it is left', left.length === 0 && await page.evaluate('window.__MC_OPENING__ === undefined'), js(left));
  await sleep(500);
  await shoot(page, '3-app');
  await end(page);
}

async function times() {
  const page = await startWithLogo();
  const frames = page.evaluate(`new Promise((done) => { let last = 0, longest = 0, count = 0; const step = (now) => {
    if (${mark('uncover')}) { if (last) { longest = Math.max(longest, now - last); count++; } last = now; }
    if (${SCREEN}) requestAnimationFrame(step); else done({ longest: Math.round(longest), count }); }; requestAnimationFrame(step); })`);
  const { longest, count } = await frames;
  await ready(page);
  const at = await page.evaluate(`Object.fromEntries(performance.getEntriesByType('mark').filter((m) => m.name.startsWith('opening-')).map((m) => [m.name.slice(8), Math.round(m.startTime)]))`);
  const boot = await waitFor({ evaluate: async () => { const line = readFileSync(join(dataDir, 'startup.log'), 'utf8').trim().split('\n').at(-1); return line.includes('renderer-boot=') && line; } }, 'startup.log', 20000);
  const [logo, shown, loaded] = ['logo', 'window-shown', 'page-loaded'].map((name) => Number(new RegExp(` ${name}=(\\d+)`).exec(boot)?.[1]));
  // Both ask for the window, whichever comes first: a page that loads as fast as the logo is drawn is as good.
  check('the window comes up with the logo and does not wait for the page', Math.abs(shown - logo) <= 100 && shown <= loaded + 100, `logo ${logo} ms, window ${shown} ms, page ${loaded} ms after the start of the process`);
  check('the logo is no flash', at.uncover - at.logo >= 750, `${at.uncover - at.logo} ms`);
  check('the app is uncovered in about half a second', at.end - at.uncover < 700, `${at.end - at.uncover} ms`);
  console.log(`     from ready to usable: ${at.uncover - at.ready} ms; frames while the app comes in: ${count}, the longest ${longest} ms`);
  await end(page);
}

/** Somebody types before the app is there. */
async function hurried() {
  const page = await startWithLogo();
  // Terminals start right after the app is ready, and as long as they hold the page nobody could use it: that time is not of the start screen.
  // Only tasks of 50 ms and more are told; the shorter ones between them are why it may be 150 ms and not the 100 of an idle page.
  await page.evaluate(`window.__held = []; new PerformanceObserver((list) => { for (const { startTime, duration } of list.getEntries()) window.__held.push([startTime, startTime + duration]); }).observe({ type: 'longtask', buffered: true })`);
  const isEarly = await page.evaluate(`!(${mark('ready')})`);
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
  const pressed = await page.evaluate('performance.now()');
  await waitFor(page, `!${SCREEN}`, 20000, 'the end of the start screen');
  const at = await page.evaluate(`({ logo: ${mark('logo')}, ready: ${mark('ready')}, uncover: ${mark('uncover')}, end: ${mark('end')} })`);
  const from = isEarly ? at.ready : Math.max(at.ready, pressed);
  const held = (await page.evaluate('window.__held')).reduce((sum, [start, end]) => sum + Math.max(0, Math.min(end, at.uncover) - Math.max(start, from)), 0);
  check('with a key the app comes as soon as it can', at.uncover - from - held <= 150 && at.end - at.uncover < 300, `${Math.round(at.uncover - from)} ms after ${isEarly ? 'it was ready' : 'the key'}, the page was held for ${Math.round(held)} of them, ${Math.round(at.end - at.uncover)} ms long, the key ${Math.round(pressed - at.logo)} ms after the logo`);
  await end(page);
}

async function hiddenMeanwhile() {
  const page = await startWithLogo();
  await page.send('Animation.enable');
  await page.send('Animation.setPlaybackRate', { playbackRate: SLOW });
  await ready(page);
  await bridgeCall(page.evaluate, 'close');
  await waitFor(page, `window.mc.windowControls.isShown().then((shown) => !shown)`, 10000, 'the window in the background');
  await waitFor(page, `!${SCREEN}`, 2000, 'the end of the start screen').then(() => check('it goes with the window', true), () => check('it goes with the window', false));
  await bridgeCall(page.evaluate, 'background', { choose: 'tray-open' });
  await waitFor(page, `window.mc.windowControls.isShown()`, 10000, 'the window back');
  check('the window comes back with the app', await page.evaluate(`!${SCREEN}`) && await covered(page) === 0);
  await end(page);
}

async function withoutIt() {
  for (const [name, how] of [['a start without a window', { args: ['--background'] }], ['an off-screen run without the switch', { opening: false }]]) {
    const page = await start(how);
    await ready(page);
    check(`${name} has no start screen`, await page.evaluate(`!${SCREEN} && !(${mark('logo')})`));
    if (how.args) {
      await bridgeCall(page.evaluate, 'background', { choose: 'tray-open' });
      await waitFor(page, `window.mc.windowControls.isShown()`, 10000, 'the window');
      check('and has the app at once when it is opened', await page.evaluate(`!${SCREEN} && !(${mark('logo')})`));
    }
    await end(page);
  }
}

try {
  await pictures();
  await times();
  await hurried();
  await hiddenMeanwhile();
  await withoutIt();
} catch (error) {
  failed = true;
  console.log(`ERROR ${error.stack ?? error}`);
} finally {
  killTree(child);
  await sleep(500);
  removeScratch(scratch);
}
console.log(failed ? 'FAILED' : 'OK');
process.exit(failed ? 1 : 0);
