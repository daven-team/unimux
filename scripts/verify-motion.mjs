// What moves in unimux and the switches for it in the real app (check build, scratch data and home; Windows; about a minute and a half).
//   A. Starts with and without the start animation, in both themes, and one where the system wants less motion: from the moment
//      the window is on the screen there is the logo or the app in it, on the ground of the theme, never an empty or a white
//      window. The app runs on a Win32 desktop of its own (own-desktop.mjs), so nothing shows up where somebody works.
//   B. "Animacja przy starcie" and "Ruchome awatary" as the user clicks them: the face of a new chat and the one of an agent that
//      works in the list move, stand still at once and move again, both switches stay after another start, and the settings say it
//      when the system wants less motion. Where the face moves, no arc turns beside it.
// verify-opening.mjs and verify-theme.mjs look at the start screen itself. Always the interface of the build for A: MC_UI_DIR
// loads a page a second time, which has no start screen and no first frame.
//
//   npm run build:check && node scripts/verify-motion.mjs [--only=starts|switches] [--times]
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noPrograms, removeScratch } from './app-env.mjs';
import { hexRgb } from './caption-lib.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { OwnDesktop } from './own-desktop.mjs';
import { bridgeCall, ensureShots } from './real-app.mjs';
import { connectPage, freePort, killTree, launchApp, sleep, waitExit, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import { TOKENS_CSS, parseTokens, resolveToken } from './tokens-lib.mjs';

if (process.platform !== 'win32') throw new Error('verify-motion is Windows only');
const js = JSON.stringify;
let failed = false;
const check = (name, ok, detail = '') => { failed ||= !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== '' ? ` - ${typeof detail === 'string' ? detail : js(detail)}` : ''}`); };
const scratch = mkdtempSync(join(tmpdir(), 'unimux-motion-'));
const ground = (theme) => `rgb(${hexRgb(resolveToken(parseTokens(readFileSync(TOKENS_CSS, 'utf8'), theme), '--surface-chrome')).join(', ')})`;
let child = null;
let desktop = null;

/** Notes in every frame, from before the first line of the page on, what stands in the window, and when the page told of its marks. */
const RECORD = `(() => {
  if (window.__starts) return;
  const all = window.__starts = [];
  const marks = window.__marks = {};
  const wrap = () => {
    const { mc } = window;
    if (!mc) { setTimeout(wrap, 0); return; }
    const { startupMark } = mc;
    mc.startupMark = (name) => { marks[name] ??= performance.timeOrigin + performance.now(); startupMark(name); };
  };
  wrap();
  const look = () => {
    const root = document.documentElement;
    const logo = document.getElementById('opening');
    const isLogo = !!logo && getComputedStyle(logo).display !== 'none';
    const now = root && {
      has: [isLogo && 'logo', document.querySelector(${js(tid('rail-settings'))}) && 'app', document.querySelector(${js(tid('window-fallback'))}) && 'failure'].filter(Boolean).join(' '),
      ground: getComputedStyle(root).backgroundColor,
      blinks: isLogo && logo.getAnimations({ subtree: true }).some((one) => one.effect.getTiming().iterations === Infinity),
    };
    if (now && JSON.stringify(now) !== JSON.stringify({ ...all.at(-1), at: undefined })) all.push({ ...now, at: Math.round(performance.timeOrigin + performance.now()) });
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})()`;

/** From now on every page of the app waits before its first line until `RECORD` is in it. */
async function recordFromTheStart(port, isCalm) {
  let browser = null;
  for (const until = Date.now() + 45000; !browser; await sleep(5)) {
    if (Date.now() > until) throw new Error('the browser of the app never came');
    browser = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => null);
  }
  const socket = new WebSocket(browser.webSocketDebuggerUrl);
  await new Promise((done, failure) => { socket.onopen = done; socket.onerror = () => failure(new Error('no way into the browser of the app')); });
  let id = 0;
  const send = (method, params = {}, sessionId = undefined) => socket.send(js({ id: ++id, method, params, sessionId }));
  socket.onmessage = ({ data }) => {
    const { method, params } = JSON.parse(data);
    if (method !== 'Target.attachedToTarget') return;
    const { sessionId } = params;
    if (params.targetInfo.type === 'page') {
      send('Page.enable', {}, sessionId);
      if (isCalm) send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, sessionId);
      send('Page.addScriptToEvaluateOnNewDocument', { source: RECORD }, sessionId);
      send('Runtime.evaluate', { expression: RECORD }, sessionId);
    }
    send('Runtime.runIfWaitingForDebugger', {}, sessionId);
  };
  send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  return socket;
}

async function stop() {
  desktop?.close();
  if (child && await waitExit(child, 5000) === null) killTree(child);
  child = desktop = null;
}

async function start({ theme, isAnimated, isCalm = false }) {
  const name = `a start in ${theme} ${isAnimated ? 'with' : 'without'} its animation${isCalm ? ', less motion wanted' : ''}`;
  const dataDir = join(scratch, `data-${theme}-${isAnimated}-${isCalm}`);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: 'p',
    settings: { language: 'pl', appMode: 'agent', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appearance: { theme, ...(!isAnimated && { startAnimation: false }) } },
    projects: [{ id: 'p', name: 'motion', path: scratch, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
      id: 't', name: 'Main', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: 'cell', profileId: 'shell' }],
    }] }],
  }));
  const port = await freePort();
  const given = process.env.MC_UI_DIR;
  delete process.env.MC_UI_DIR;
  desktop = new OwnDesktop();
  child = launchApp({ dataDir, scratch, port, offscreen: false, extraEnv: noPrograms(), ownDesktop: desktop.spawn });
  const recorder = await recordFromTheStart(port, isCalm);
  const page = await connectPage(port, { timeoutMs: 45000 });
  if (given) process.env.MC_UI_DIR = given;
  await waitFor(page, `window.__mc?.useStore?.getState?.().ready === true && !document.getElementById('opening')`, 45000, 'the app');
  await waitFor(page, `!!window.__marks['renderer-boot']`, 20000, 'the end of the start');
  await sleep(500);
  const [frames, told] = await page.evaluate('[window.__starts, window.__marks]');
  // The page hears of its window late, so the moment it came up is the one of the app itself. A mark that both know puts their
  // clocks together: the app has it a little later than the page, so the closest one counts.
  const log = readFileSync(join(dataDir, 'startup.log'), 'utf8').trim().split('\n').at(-1);
  const known = Object.fromEntries([...log.matchAll(/ ([a-z-]+)=(\d+)/g)].map(([, mark, ms]) => [mark, Number(ms)]));
  const up = Math.round(known['window-shown'] + Math.max(...Object.entries(told).filter(([mark]) => mark in known).map(([mark, at]) => at - known[mark])));
  const seen = frames.filter((frame, i) => (frames[i + 1]?.at ?? Infinity) > up);
  if (process.argv.includes('--times')) console.log(js(known), js(frames.map((f) => [f.at - up, f.has])));
  const empty = (seen.find((frame) => frame.has)?.at ?? Infinity) - up;
  check(`${name}: the window is never empty`, empty <= 20 && seen.at(-1).has !== '', `empty for ${empty} ms`);
  check(`${name}: ${isAnimated ? 'it begins with the logo' : 'it begins with the app, no logo'}`, isAnimated ? seen.some((frame) => frame.has.includes('logo')) : seen.at(-1).has === 'app' && !frames.some((frame) => frame.has.includes('logo')), frames);
  check(`${name}: its ground is ${theme} in every frame`, seen.every((frame) => frame.ground === ground(theme)), [ground(theme), ...new Set(seen.map((frame) => frame.ground))]);
  if (isAnimated) check(`${name}: the cursor of the logo ${isCalm ? 'stands still' : 'blinks'}`, frames.some((frame) => frame.blinks) !== isCalm, frames);
  const { main } = await bridgeCall(page.evaluate, 'theme');
  check(`${name}: behind the page it is ${theme} too`, main.theme === theme && [main.behind, main.ground].every((color) => color && `rgb(${hexRgb(color).join(', ')})` === ground(theme)), main);
  recorder.close();
  page.close();
  await stop();
}

/** The switches, as the user meets them; off the screen, with a chat. */
async function switches() {
  const seed = seedChatApp(join(scratch, 'chat'), { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' } });
  const run = async () => {
    const app = await startChatApp(seed, { onChild: (c) => { child = c; } });
    await app.ui.openAgentMode();
    return app;
  };
  /** One agent works, as the list hears of it. */
  const work = async ({ page, chat }) => {
    const { thread } = await chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask' });
    const at = Date.now();
    await bridgeCall(page.evaluate, 'emit', { event: 'chat:threads', args: [{ upserts: [{ ...thread, id: 'at-work', isMain: true, status: 'working', title: 'Work', titleSource: 'user', updatedAt: at, unread: 0, needsYou: false, lastMessage: { from: 'agent', text: 'Reads the files.', at } }], removed: [] }] });
    await waitFor(page, `!!${FACE}`, 10000, 'the row of who works');
  };
  const FACE = `document.querySelector('[data-testid^="agent-item-"] [data-mood="working"]')`;
  /** Pictures of that face within two seconds: how many of them are different, and whether an arc turns beside it. */
  const look = async (page) => {
    const clip = await page.evaluate(`(() => { const { x, y, width, height } = ${FACE}.getBoundingClientRect(); return { x, y, width, height, scale: 1 }; })()`);
    const pictures = new Set();
    for (let i = 0; i < 9; i++) {
      pictures.add((await page.send('Page.captureScreenshot', { format: 'png', clip })).data);
      await sleep(220);
    }
    return { count: pictures.size, hasArc: await page.evaluate(`!!${FACE}.closest('[data-testid^="agent-item-"]').querySelector('[data-state="working"]')`) };
  };
  const inList = async (page, moves, when) => {
    const { count, hasArc } = await look(page);
    check(`${when} the face of who works ${moves ? 'moves, without an arc beside it' : 'stands still, with the arc beside it'}`, moves ? count > 2 && !hasArc : count === 1 && hasArc, { count, hasArc });
  };
  // The face over a new chat: a canvas for a round now and then, else a drawing.
  const canvas = `document.querySelector(${js(`${tid('chat-welcome')} canvas`)})`;
  const alive = `!!${canvas}?.parentElement.classList.contains('is-live')`;
  const still = `!${canvas} && !!document.querySelector(${js(tid('chat-welcome'))})`;
  const is = (page, expression, timeoutMs = 15000) => waitFor(page, expression, timeoutMs, expression).then(() => true, () => false);
  const settings = async ({ page, ui }) => {
    await ui.click(tid('rail-settings'));
    await ui.see(tid('settings-section-appearance'), 'the settings');
    await ui.click(tid('settings-section-appearance'));
    await ui.see(tid('settings-moving-faces'), 'the switch of the faces');
    return {
      isOn: (id) => page.evaluate(`document.querySelector(${js(tid(id))}).getAttribute('aria-checked') === 'true'`),
      hints: () => page.evaluate(`[...document.querySelectorAll('[data-settings-row="appearance.startAnimation"], [data-settings-row="appearance.movingFaces"]')].filter((row) => row.textContent.includes('System ogranicza animacje')).length`),
      flip: (id) => ui.click(tid(id)),
      async close() {
        await ui.click(tid('settings-close'));
        await ui.gone(tid('settings-moving-faces'), 'settings');
      },
    };
  };
  const calm = (page, on) => page.send('Emulation.setEmulatedMedia', { features: on ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] });

  let app = await run();
  await app.ui.newFrom();
  if (!await is(app.page, alive, 20000)) {
    check('the face of a new chat moves', false, 'no canvas; a computer without a graphics card has pictures only');
  } else {
    check('the face of a new chat moves', true);
    await calm(app.page, true);
    check('it stands still at once when the system wants less motion', await is(app.page, still, 3000));
    await calm(app.page, false);
    check('and moves again when it no longer does', await is(app.page, alive));
  }
  await work(app);
  await inList(app.page, true, 'in the list');
  await app.ui.shot('motion-list');
  await calm(app.page, true);
  await sleep(300);
  await inList(app.page, false, 'when the system wants less motion');
  await calm(app.page, false);
  let page = await settings(app);
  check('both are on from the start, without a hint', await page.isOn('settings-start-animation') && await page.isOn('settings-moving-faces') && await page.hints() === 0);
  await calm(app.page, true);
  await sleep(200);
  check('both say that the system limits the animations', await page.hints() === 2, await page.hints());
  await app.ui.shot('motion-reduced');
  await calm(app.page, false);
  await page.flip('settings-start-animation');
  await page.flip('settings-moving-faces');
  await sleep(200);
  check('a click switches each off', !await page.isOn('settings-start-animation') && !await page.isOn('settings-moving-faces'));
  await page.close();
  await app.ui.newFrom();
  await sleep(2500);
  check('the face of a new chat stands still then', await app.page.evaluate(still));
  await inList(app.page, false, 'switched off,');
  await app.ui.shot('motion-still');
  const saved = () => JSON.parse(readFileSync(join(seed.dataDir, 'state.json'), 'utf8')).settings.appearance ?? {};
  for (const end = Date.now() + 8000; saved().movingFaces !== false && Date.now() < end;) await sleep(200);
  check('both are saved', saved().startAnimation === false && saved().movingFaces === false, saved());
  await killTree(child);
  await waitExit(child, 10000);
  await sleep(1000);

  app = await run();
  await app.ui.newFrom();
  await sleep(2500);
  check('after another start it still stands still', await app.page.evaluate(still));
  page = await settings(app);
  check('and both are still off', !await page.isOn('settings-start-animation') && !await page.isOn('settings-moving-faces'));
  await page.flip('settings-moving-faces');
  await page.close();
  await app.ui.newFrom();
  check('switched on again it moves', await is(app.page, alive, 20000));
  await work(app);
  await inList(app.page, true, 'switched on again');
}

try {
  ensureShots();
  const only = process.argv.find((one) => one.startsWith('--only='))?.slice(7);
  if (only !== 'switches') {
    await start({ theme: 'dark', isAnimated: false });
    await start({ theme: 'light', isAnimated: false });
    await start({ theme: 'dark', isAnimated: true });
    await start({ theme: 'light', isAnimated: true });
    await start({ theme: 'light', isAnimated: true, isCalm: true });
  }
  if (only !== 'starts') await switches();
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
