// The panel of the browser beside a chat in the real app, against a browser that is a picture (browser-fake.mjs): the page is played
// through a sequence of changes of the layout at three scales and two sizes of the window, and every frame is looked at. What the
// system does with the real page (its own window, the keyboard) is not seen here.
//
//   npm run build:check                      (or a check build of before with MC_APP_BINARY and MC_UI_DIR)
//   node scripts/verify-browser-panel.mjs    [--shots]: only the pictures, into MC_SHOTS_DIR
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_BROWSER } from './browser-fake.mjs';
import { pacedScenario, seedChatApp, startChatApp } from './chat-app.mjs';
import { killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const isLook = process.argv.includes('--shots');
const SIZES = [[1400, 900], [800, 500]];
const SCALES = [1, 1.25, 1.5];
/** So long the page may stand beside its place in one change: its picture is on its way. */
const MAX_OFF_MS = 260;
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };
const root = mkdtempSync(join(tmpdir(), 'browser-panel-'));
let child;

const TABS = [
  { id: 1, url: 'https://zielona-szklarnia.example/cien', title: 'Rośliny do cienia - Zielona Szklarnia', isLoading: false, isSecure: true },
  { id: 2, url: 'https://pogoda.example/', title: 'Pogoda na weekend', isLoading: false, isSecure: true },
];
const STEPS = [
  { kind: 'opened', site: 'zielona-szklarnia.example', url: 'https://zielona-szklarnia.example/', at: 0 },
  { kind: 'looked', site: 'zielona-szklarnia.example', url: 'https://zielona-szklarnia.example/', at: 1 },
  { kind: 'typed', site: 'zielona-szklarnia.example', element: 'Szukaj', text: 'paproć', at: 2 },
  { kind: 'pressed', site: 'zielona-szklarnia.example', element: 'Do koszyka', at: 3, failure: 'The user refused. Nothing was done.' },
];

async function main() {
  const seed = seedChatApp(root, { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent', agentBrowser: true } });
  const scenario = pacedScenario(root, 'stream-text', 400).file;
  const app = await startChatApp(seed, { env: { UNIMUX_FAKE_SCENARIO_FILE: scenario }, onChild: (c) => { child = c; } });
  const { page, ui } = app;
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_BROWSER });
  await page.evaluate('window.__before = 2');
  await page.send('Page.reload');
  await waitFor(page, '!window.__before && !!window.__browser && window.__chatPort === true && window.__mc?.useStore?.getState?.().ready === true', 60000, 'the page with the fake browser');

  let isTall = true;
  const size = async ([width, height], scale = 1) => { isTall = height > 600; await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }); await sleep(500); };
  const show = (view, log) => page.evaluate(`window.__browser.show(${js(view)}, ${js(log ?? null)}), true`);
  const theme = (value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  const mouse = (type, x, y, buttons = 0) => page.send('Input.dispatchMouseEvent', { type, x, y, button: buttons || type !== 'mouseMoved' ? 'left' : 'none', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
  const boxOf = (id) => page.evaluate(`(() => { const r = document.querySelector(${js(tid(id))})?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`);

  await size(SIZES[0]);
  const { thread } = await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text: 'Znajdź mi paproć do ciemnego pokoju, do 60 zł.', attachments: [] } });
  await ui.openThread(thread.id);
  await ui.gone(tid('chat-stop'), 'work of the agent', 40000);
  const threadId = thread.id;
  const now = Date.now();
  const log = STEPS.map((step) => ({ ...step, at: now - 60000 * (5 - step.at) }));
  const openPanel = async () => { if (!(await ui.has(tid('browser')))) await ui.click(tid('right-tab-browser')); await ui.see(tid('browser'), 'the panel of the browser'); };
  const closePanel = async () => { if (await ui.has(tid('right-panel-close'))) await ui.click(tid('right-panel-close')); await sleep(200); };

  if (isLook) return look();

  /** Plays one change and tells what somebody in front of the window saw. */
  async function plays(where, what, change, { isLive = true, rest = 1100, isNew = false } = {}) {
    await page.evaluate('window.__browser.watch(), window.__browser.places.length = 0, true');
    await change();
    await sleep(rest);
    const frames = await page.evaluate('window.__browser.stop()');
    const places = await page.evaluate('window.__browser.places.length');
    const scale = await page.evaluate('devicePixelRatio');
    let off = 0; let empty = 0; let hidden = 0;
    for (let i = 1; i < frames.length; i++) {
      const ms = Math.min(50, frames[i].at - frames[i - 1].at);
      if (frames[i].off > 1.01 / scale) off += ms;
      if (frames[i].isEmpty) empty += ms;
      if (frames[i].hidden > 0) hidden += ms;
    }
    const last = frames.at(-1);
    const end = last && last.isLive === isLive && last.off <= 1.01 / scale && last.hidden === 0;
    expect(frames.length > 20 && end && off <= MAX_OFF_MS && empty <= (isNew ? 80 : 20) && hidden <= MAX_OFF_MS, `${where}, ${what}: beside its place ${Math.round(off)} ms, nothing there ${Math.round(empty)} ms, over a floating box ${Math.round(hidden)} ms, ${places} places in ${frames.length} frames${end ? '' : `, ends wrong ${js(last)}`}`);
  }

  for (const at of SIZES) {
    for (const scale of SCALES) {
      const where = `${at.join('x')} at ${scale * 100} %`;
      await size(at, scale);
      await openPanel();
      await show({ threadId, tabs: TABS, current: 1, holder: 'nobody' }, log);
      await ui.see(tid('browser-page'), 'the place of the page');
      await sleep(700);
      await plays(where, 'a menu opens over it', () => ui.click(tid('right-panel-more')));
      await plays(where, 'the menu closes', () => ui.press('Escape', 27));
      await plays(where, 'the agent takes it', () => show({ holder: 'agent', step: STEPS[2] }));
      // The click goes through the page to its place in the window, and the user goes on writing where they were.
      const start = await page.evaluate(`(() => { const box = document.querySelector(${js(tid('chat-composer'))}); (box.matches('textarea, [contenteditable]') ? box : box.querySelector('textarea, [contenteditable]')).focus(); return box.contains(document.activeElement); })()`);
      const middle = await boxOf('browser-page');
      await mouse('mouseMoved', middle.x + middle.width / 2, middle.y + middle.height / 2);
      await mouse('mousePressed', middle.x + middle.width / 2, middle.y + middle.height / 2, 1);
      await mouse('mouseReleased', middle.x + middle.width / 2, middle.y + middle.height / 2);
      await sleep(150);
      const after = await page.evaluate(`({ isFlashing: getComputedStyle(document.querySelector(${js(tid('browser-take'))}).parentElement).outlineStyle !== 'none', isWriting: document.querySelector(${js(tid('chat-composer'))}).contains(document.activeElement), on: document.activeElement.dataset.testid })`);
      expect(start && after.isFlashing && after.isWriting, `${where}: a click on the page of the agent flashes "Przejmij" and leaves the message field its focus ${js(after)}`);
      await plays(where, 'the bar goes', () => show({ holder: 'nobody', step: undefined }));
      await plays(where, 'a dialog opens', async () => { await ui.click(tid('right-panel-more')); await ui.see(tid('browser-menu-steps'), 'the menu'); await ui.click(tid('browser-menu-steps')); }, { isLive: false });
      await plays(where, 'the dialog closes', () => ui.press('Escape', 27));
      await plays(where, 'the message field grows', () => ui.fill('chat-composer', 'a\nb\nc\nd'));
      await plays(where, 'and gets small again', () => ui.fill('chat-composer', ''));
      if (isTall) {
        await plays(where, 'the edge of the panel is dragged', async () => {
          const edge = await boxOf('panel-resize-snippets');
          const y = edge.y + 200; let x = edge.x + edge.width / 2;
          await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, 1);
          for (let i = 0; i < 30; i++) { x += i < 20 ? -7 : 5; await mouse('mouseMoved', x, y, 1); await sleep(16); }
          await mouse('mouseReleased', x, y);
        });
        await plays(where, 'it takes the place of the chat', () => ui.click(tid('browser-grow')));
        await plays(where, 'the message field grows under the big view', () => ui.fill('chat-composer', 'a\nb\nc\nd\ne'));
        await plays(where, 'and gets small again under it', () => ui.fill('chat-composer', ''));
        await plays(where, 'it goes back beside the chat', () => ui.click(tid('browser-to-chat')));
      }
      await plays(where, 'the window is resized', async () => {
        for (let i = 1; i <= 16; i++) { await page.send('Emulation.setDeviceMetricsOverride', { width: at[0] - 6 * i, height: at[1] - 4 * i, deviceScaleFactor: scale, mobile: false }); await sleep(20); }
        for (let i = 15; i >= 0; i--) { await page.send('Emulation.setDeviceMetricsOverride', { width: at[0] - 6 * i, height: at[1] - 4 * i, deviceScaleFactor: scale, mobile: false }); await sleep(20); }
      });
      await plays(where, 'Settings lie over all', () => page.evaluate(`window.__mc.useStore.setState((st) => ({ ui: { ...st.ui, settingsActive: true } })), true`), { isLive: false });
      await plays(where, 'Settings close', () => page.evaluate(`window.__mc.useStore.setState((st) => ({ ui: { ...st.ui, settingsActive: false } })), true`));
      await plays(where, 'another tool takes the panel', () => ui.click(tid('right-tab-files')), { isLive: false });
      await plays(where, 'and the browser is back', () => ui.click(tid('right-tab-browser')), { isNew: true });
      await plays(where, 'the panel is put away', () => ui.click(tid('titlebar-right-panel')), { isLive: false });
      await plays(where, 'and called back', () => ui.click(tid('titlebar-right-panel')), { isNew: true });
      expect((await page.evaluate('window.__browser.places.length')) < 6, `${where}: a page at rest is told nothing`);
      await closePanel();
    }
  }

  async function look() {
    for (const value of ['light', 'dark']) {
      await theme(value);
      for (const at of SIZES) {
        const name = (what) => `browser-${what}-${at[0]}-${value}`;
        await size(at);
        await closePanel();
        await show({ threadId, tabs: [], current: 0, holder: 'nobody', isStopped: false, step: undefined }, log);
        await page.evaluate(`document.activeElement?.blur(), true`);
        await ui.click(tid('titlebar-right-panel'));
        await ui.see(tid('right-start'), 'the empty panel');
        await ui.shot(name('start'));
        await ui.click(tid('right-start-browser'));
        await ui.see(tid('browser-empty'), 'the empty browser');
        await ui.shot(name('empty'));
        await show({ tabs: TABS, current: 1 });
        await sleep(700);
        await ui.shot(name('small'));
        await show({ holder: 'agent', step: STEPS[2] });
        await sleep(500);
        await ui.shot(name('agent'));
        await ui.click(tid('right-panel-more'));
        await sleep(300);
        await ui.shot(name('menu'));
        await ui.press('Escape', 27);
        await show({ holder: 'asked', asked: 'signIn' });
        await sleep(500);
        await ui.shot(name('asked'));
        await ui.click(tid('browser-grow'));
        await sleep(900);
        await ui.shot(name('big-asked'));
        await show({ holder: 'agent' });
        await sleep(500);
        await ui.shot(name('big'));
        await ui.click(tid('right-panel-more'));
        await ui.click(tid('browser-menu-steps'));
        await sleep(900);
        await ui.shot(name('steps'));
        await ui.press('Escape', 27);
        await sleep(300);
        await show({ holder: 'nobody', tabs: [{ ...TABS[0], hasFailed: 'tookTooMuch' }] });
        await sleep(400);
        await ui.shot(name('failed'));
        await ui.click(tid('browser-to-chat'));
        await sleep(300);
        await ui.shot(name('failed-small'));
      }
    }
    // A question of the agent stands between the page and the message field, and can be answered there.
    copyFileSync(pacedScenario(root, 'approval', 400).file, scenario);
    const asking = await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text: 'Zapisz to w pliku.', attachments: [] } });
    await size(SIZES[0]);
    await ui.openThread(asking.thread.id);
    await show({ threadId: asking.thread.id, tabs: TABS, current: 1, holder: 'nobody', step: undefined });
    await openPanel();
    if (await ui.has(tid('browser-grow'))) await ui.click(tid('browser-grow'));
    await waitFor(page, `document.querySelector(${js(tidStart('approval-card-'))})?.getBoundingClientRect().height > 60`, 30000, 'the question of the agent');
    for (const value of ['light', 'dark']) {
      await theme(value);
      for (const at of SIZES) {
        await size(at);
        await sleep(900);
        await ui.shot(`browser-question-${at[0]}-${value}`);
      }
    }
    const free = await page.evaluate(`[...document.querySelectorAll(${js(`${tidStart('approval-card-')} button, ${tid('chat-composer')}`)})].filter((el) => el.checkVisibility()).map((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })`);
    expect(free.length > 1 && free.every(Boolean), `the question and the message field are free under the page ${js(free)}`);
    await size(SIZES[0]);
    await ui.click(tid('rail-settings'));
    await sleep(600);
    await page.evaluate(`[...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent === 'Działanie aplikacji').click(), true`);
    await sleep(900);
    await ui.shot('browser-settings');
  }
}

try {
  await main();
} finally {
  if (child) killTree(child);
  await sleep(500);
  try { rmSync(root, { recursive: true, force: true }); } catch { /* the app still writes its last lines */ }
}
console.log(problems.length ? `\n${problems.length} problems` : '\nall good');
process.exit(problems.length ? 1 : 0);
