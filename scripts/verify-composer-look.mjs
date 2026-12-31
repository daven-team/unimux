// The row of the composer and what stands around it in the real app (Windows): nothing jumps while the user writes, a narrow
// window folds the button of the conversation under the plus, and a dialog shades the whole title bar.
//
//   npm run build:check
//   node scripts/verify-composer-look.mjs
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodePng } from './caption-lib.mjs';
import { pacedScenario, seedChatApp, startChatApp } from './chat-app.mjs';
import { killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const SIZES = [[1400, 880], [1100, 700], [800, 500]];
/** The one where the composer has no room for all of its buttons. */
const NARROW = 800;
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };
const root = mkdtempSync(join(tmpdir(), 'composer-look-'));
let child;
/** The buttons of the composer stand in one row; the box around it is the field. */
const ROW = `document.querySelector(${js(tid('chat-add'))}).parentElement`;

async function main() {
  const seed = seedChatApp(root, { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' } });
  // With a second project the chat says where it works.
  const file = join(seed.dataDir, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.projects.push({ ...state.projects[0], id: 'second', name: 'Second', tabs: [], activeTabId: null });
  writeFileSync(file, js(state));
  const slow = pacedScenario(root, 'slow-stream', 40).file;
  // A microphone that hears nothing: a second of silence.
  const microphone = join(root, 'silence.wav');
  const wav = Buffer.alloc(44 + 32000);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + 32000, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(32000, 40);
  writeFileSync(microphone, wav);
  const app = await startChatApp(seed, { env: { UNIMUX_FAKE_SCENARIO_FILE: slow, MC_FEATURES: 'voice=on,screenPicture=on', MC_FAKE_VOICE: 'Hello', MC_FAKE_MIC: microphone }, onChild: (c) => { child = c; } });
  const { page, ui } = app;

  const size = async ([width, height]) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(350);
  };
  /** Where each button of the row stands; one that is not drawn is not in it. */
  const row = () => page.evaluate(`Object.fromEntries([...${ROW}.querySelectorAll('button')]
    .filter((b) => b.checkVisibility()).map((b) => [b.dataset.testid, Math.round(b.getBoundingClientRect().x)]))`);
  const empty = async () => {
    await ui.fill('chat-composer', '');
    await sleep(100);
  };
  /** The ring, the conversation, the microphone and the button at the end, in this order, stay where they are when the first letter comes. */
  async function writes(when, last) {
    for (const at of SIZES) {
      await size(at);
      const before = await row();
      await ui.write('S');
      const after = await row();
      const kept = ['chat-add', 'chat-context', ...(at[0] === NARROW ? [] : ['voice-talk']), 'voice-dictate'].every((id) => before[id] !== undefined && before[id] === after[id]);
      expect(kept && before[last] !== undefined && before[last] === after['chat-send'], `${at[0]} px, ${when}: the first letter moves no button ${js(before)}`);
      const isFolded = after['voice-talk'] === undefined;
      const inOrder = isFolded ? after['chat-context'] < after['voice-dictate'] : after['chat-context'] < after['voice-talk'] && after['voice-talk'] < after['voice-dictate'];
      expect(isFolded === (at[0] === NARROW) && inOrder && after['voice-dictate'] < after['chat-send'] && (last === 'chat-send' || after['chat-stop'] < after['chat-context']), `${at[0]} px, ${when}: ring, conversation, microphone, send; what comes and goes stands before them`);
      await empty();
    }
  }

  const { thread } = await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text: 'Hello', attachments: [] } });
  await ui.openThread(thread.id);
  await ui.see(tid('chat-stop'), 'the agent at work', 30000);
  if (await ui.has(tid('right-panel-close'))) await ui.click(tid('right-panel-close'));
  await ui.see(tid('chat-context'), 'the ring of the context', 30000);
  await writes('the agent works', 'chat-stop');
  await ui.click(tid('chat-stop'));
  await ui.gone(tid('chat-stop'), 'stop button', 20000);
  await writes('the agent rests', 'chat-send');

  for (const at of SIZES) {
    await size(at);
    expect(await page.evaluate(`document.documentElement.scrollWidth <= innerWidth && ${ROW}.scrollWidth <= ${ROW}.clientWidth`), `${at[0]} px: nothing is wider than its place`);
    const isFolded = (await row())['voice-talk'] === undefined;
    await ui.click(tid('chat-add'));
    await ui.see(tid('chat-add-file'), 'the menu of the plus');
    expect(isFolded === (at[0] === NARROW) && await ui.has(tid('chat-add-talk')) === isFolded, `${at[0]} px: the conversation is ${isFolded ? 'a row under the plus' : 'a button'}, and only that`);
    await ui.press('Escape', 27);
    await ui.gone(tid('chat-add-file'), 'menu of the plus');
  }

  // A conversation: its pill floats at the top of the chat, in its middle, and the four buttons stay.
  await size(SIZES[0]);
  const rest = await row();
  await ui.click(tid('voice-talk'));
  await ui.see(tid('voice-bar'), 'the pill of the conversation', 20000);
  await waitFor(page, `document.querySelector(${js(tid('voice-talk'))})?.getAttribute('aria-pressed') === 'true'`, 20000, 'the pressed button of the conversation');
  for (const at of SIZES) {
    await size(at);
    const [pill, field, chat] = await page.evaluate(`[document.querySelector(${js(tid('voice-bar'))}), ${ROW}.parentElement, document.querySelector(${js(tid('chat-view'))})].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; })`);
    const isOver = pill[3] < field[2] && pill[2] >= chat[2] && pill[2] - chat[2] < 80 && Math.abs(pill[0] + pill[1] - chat[0] - chat[1]) < 2 && pill[1] - pill[0] <= Math.min(600, chat[1] - chat[0]) + 1;
    expect(isOver, `${at[0]} px: the pill floats at the top of the chat, in its middle ${js([pill, field, chat])}`);
  }
  await size(SIZES[0]);
  expect(js(await row()) === js(rest), 'the conversation moves no button of the composer');
  await ui.click(tid('voice-talk'));
  await ui.gone(tid('voice-bar'), 'pill');

  const { name } = state.projects[0];
  expect((await ui.text(tid('chat-header'))).includes(name), 'the head names the project');
  expect(!(await page.evaluate(`${ROW}.parentElement.parentElement.textContent.includes(${js(name)})`)), 'and no line over the field does');
  await size([NARROW, 500]);
  expect(!(await ui.text(tid('chat-header'))).includes(name), 'a narrow head keeps its room for the title');

  // The list of skills from the plus follows the composer.
  await size(SIZES[0]);
  await ui.click(tid('chat-add'));
  await ui.click(tid('chat-add-prompt'));
  await ui.see(tid('chat-prompts'), 'the list of skills');
  await size(SIZES[1]);
  const [list, box] = await page.evaluate(`[document.querySelector(${js(tid('chat-prompts'))}), ${ROW}.parentElement].map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.bottom)]; })`);
  expect(list[0] === box[0] && list[2] <= box[1], `the list of skills stands over the composer after a change of the window ${js([list, box])}`);
  await ui.press('Escape', 27);
  await ui.gone(tid('chat-prompts'), 'list of skills');

  // The library has its buttons in the head, like the other tools.
  await ui.click(tid('right-tab-library'));
  await ui.see(tid('library-panel'), 'the library');
  await page.evaluate(`window.__mc.useStore.setState((st) => ({ s: { ...st.s, notes: [{ id: 'n', name: 'N', text: 'T', updatedAt: 1 }] } })), true`);
  await ui.see(tid('library-new'), 'the plus of the library');
  expect(await page.evaluate(`${js([tid('library-new'), tid('library-sort')])}.every((selector) => { const el = document.querySelector(selector); return el !== null && !el.closest(${js(tid('library-panel'))}); })`), 'the buttons of the library stand in its head');
  await ui.click(tid('right-panel-close'));

  // The window buttons have no ground of their own.
  await size(SIZES[0]);
  for (const theme of ['light', 'dark']) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    /** A pixel of the title bar left of the buttons, one between the glyphs, and whether a glyph is there. */
    const pixels = async () => {
      await sleep(400);
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 1200, y: 0, width: 200, height: 36, scale: 1 } });
      const img = decodePng(Buffer.from(data, 'base64'));
      const at = (x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)].join();
      const glyphs = new Set(Array.from({ length: 137 }, (_, i) => at(63 + i, 18)));
      return { bar: at(55, 18), between: at(108, 8), hasGlyphs: glyphs.size > 1 };
    };
    const free = await pixels();
    await ui.click(tid('titlebar-search'));
    await waitFor(page, `!!document.querySelector('[role="dialog"]')`, 5000, 'the palette');
    const shaded = await pixels();
    expect(free.bar === free.between && free.hasGlyphs, `${theme}: the window buttons stand on the title bar ${js(free)}`);
    expect(shaded.bar === shaded.between && shaded.bar !== free.bar && shaded.hasGlyphs, `${theme}: a dialog shades the title bar and what is under its buttons ${js(shaded)}`);
    await ui.press('Escape', 27);
    await waitFor(page, `!document.querySelector('[role="dialog"]')`, 5000, 'the end of the palette');
  }
}

try {
  await main();
} catch (error) {
  problems.push(error.message);
  console.error(error);
} finally {
  if (child) await killTree(child);
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
console.log(problems.length ? `FAILED: ${problems.length}` : 'all good');
process.exit(problems.length ? 1 : 0);
