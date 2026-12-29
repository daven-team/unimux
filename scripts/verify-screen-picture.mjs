// The picture of the screen for a message in the real app (Windows): the windows over the displays, the cut and the marks, and
// the picture in the composer. The app runs off the screen, so the picture is a made-up one and the desktop is never read.
//
//   npm run build:check
//   node scripts/verify-screen-picture.mjs
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedChatApp, startChatApp, uiOf } from './chat-app.mjs';
import { ensureShots } from './real-app.mjs';
import { connectPage, killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };
const root = mkdtempSync(join(tmpdir(), 'screen-picture-'));
let child;

const mouse = (page, type, [x, y], buttons) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
async function drag(page, points) {
  await mouse(page, 'mousePressed', points[0], 1);
  for (const point of points.slice(1)) await mouse(page, 'mouseMoved', point, 1);
  await mouse(page, 'mouseReleased', points.at(-1), 0);
  await sleep(150);
}
const press = async (page, key, code) => {
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key, windowsVirtualKeyCode: code, ...(type === 'keyDown' && key === 'Enter' && { text: '\r' }) });
};

async function main() {
  const seed = seedChatApp(root, { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' } });
  const app = await startChatApp(seed, { env: { MC_FEATURES: 'screenPicture=on' }, onChild: (c) => { child = c; } });
  const { page } = app;
  const overlays = async () => (await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json()).filter((t) => t.url.includes('/desk/screen.html'));
  const until = async (count) => {
    for (const end = Date.now() + 20000; (await overlays()).length !== count && Date.now() < end;) await sleep(50);
    return (await overlays()).length === count;
  };
  const { thread } = await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text: 'Hello', attachments: [] } });
  await waitFor(page, `window.mc.chat.list().then((all) => all.some((t) => t.id === ${js(thread.id)} && t.status === 'idle'))`, 60000, 'the end of the turn');
  const ui = uiOf(page);
  await ui.openThread(thread.id);

  const ask = async () => {
    const from = Date.now();
    await ui.click(tid('chat-add'));
    await ui.click(tid('chat-add-screen'));
    expect(await until(2), 'a window over each of the two made-up displays');
    // Either will do: both have the same page.
    const [found] = await overlays();
    const first = await connectPage(app.port, { match: found?.id, timeoutMs: 5000 });
    await waitFor(first, `document.documentElement.dataset.windowShown !== 'false' && !!document.querySelector(${js(tid('screen-hint'))})`, 15000, 'the page over the screen');
    console.log(`     ${Date.now() - from} ms from the click`);
    return first;
  };

  let screen = await ask();
  expect(await page.evaluate(`window.mc.takeScreen().then((taken) => taken.fault)`) === 'busy', 'a second one is refused');
  const { data } = await screen.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(ensureShots(), 'screen-picture.png'), Buffer.from(data, 'base64'));
  const [width, height] = await screen.evaluate('[innerWidth, innerHeight]');
  await drag(screen, [[width * 0.2, height * 0.2], [width * 0.4, height * 0.4], [width * 0.7, height * 0.6]]);
  const area = await screen.evaluate(`document.querySelector(${js(tid('screen-page'))}).dataset.area`);
  const [, , w, h] = area.split(',').map(Number);
  await mouse(screen, 'mousePressed', [width * 0.3, height * 0.3], 1);
  await mouse(screen, 'mouseMoved', [width * 0.4, height * 0.4], 1);
  await press(screen, 'Escape', 27);
  await mouse(screen, 'mouseReleased', [width * 0.4, height * 0.4], 0);
  expect(await screen.evaluate(`document.querySelector(${js(tid('screen-page'))}).dataset.area === '${area}' && document.querySelector(${js(tid('screen-undo'))}).disabled`), 'Esc in the middle of a stroke drops only the stroke');
  await drag(screen, [[width * 0.3, height * 0.3], [width * 0.35, height * 0.4], [width * 0.5, height * 0.5]]);
  await press(screen, 'Enter', 13);
  expect(await until(0), 'all of them go when the picture is added');
  await waitFor(page, `!!document.querySelector(${js(tid('chat-composer'))}) && [...document.images].some((img) => img.naturalWidth > 0 && Math.abs(img.naturalWidth / img.naturalHeight - ${w / h}) < 0.02)`, 15000, 'the picture in the composer');
  expect(true, `the picture of ${w} x ${h} stands in the composer`);

  screen = await ask();
  await press(screen, 'Escape', 27);
  expect(await until(0), 'Esc closes all of them');
  screen = await ask();
  await screen.send('Page.crash').catch(() => {});
  expect(await until(0), 'a page that dies takes them along');
  await waitFor(page, `document.body.textContent.includes('Nie udało się zrobić zrzutu ekranu.')`, 5000, 'the word about it');
  screen = await ask();
  await press(screen, 'Escape', 27);
  expect(await until(0), 'and the next one works');
}

try {
  await main();
} catch (error) {
  problems.push(error.message);
  console.error(error);
} finally {
  if (child) await killTree(child);
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(problems.length ? `FAILED: ${problems.length}` : 'all good');
process.exit(problems.length ? 1 : 0);
