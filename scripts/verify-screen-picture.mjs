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
import { screenPage, screensAre, screenTargets } from './screen-page.mjs';
import { killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };
const root = mkdtempSync(join(tmpdir(), 'screen-picture-'));
let child;

async function main() {
  const seed = seedChatApp(root, { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' } });
  const app = await startChatApp(seed, { env: { MC_FEATURES: 'screenPicture=on' }, onChild: (c) => { child = c; } });
  const { page, port } = app;
  const { thread } = await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text: 'Hello', attachments: [] } });
  await waitFor(page, `window.mc.chat.list().then((all) => all.some((t) => t.id === ${js(thread.id)} && t.status === 'idle'))`, 60000, 'the end of the turn');
  const ui = uiOf(page);
  await ui.openThread(thread.id);

  const ask = async () => {
    const from = Date.now();
    await ui.click(tid('chat-add'));
    await ui.click(tid('chat-add-screen'));
    expect(await screensAre(port, 2), 'a window over each of the two made-up displays');
    // Either will do: both have the same page.
    const screen = await screenPage(port);
    console.log(`     ${Date.now() - from} ms from the click`);
    return screen;
  };

  let screen = await ask();
  expect(await page.evaluate(`window.mc.takeScreen().then((taken) => taken.fault)`) === 'busy', 'a second one is refused');
  const { data } = await screen.page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(ensureShots(), 'screen-picture.png'), Buffer.from(data, 'base64'));
  const [width, height] = await screen.size();
  const at = (across, down) => [width * across, height * down];
  await screen.drag(at(0.2, 0.2), at(0.4, 0.4), at(0.7, 0.6));
  const area = await screen.area();
  const [, , w, h] = area;
  await screen.down(at(0.3, 0.3));
  await screen.move(at(0.4, 0.4));
  await screen.press('Escape');
  await screen.up(at(0.4, 0.4));
  expect(js(await screen.area()) === js(area) && await screen.page.evaluate(`document.querySelector(${js(tid('screen-undo'))}).disabled`), 'Esc in the middle of a stroke drops only the stroke');
  await screen.drag(at(0.3, 0.3), at(0.35, 0.4), at(0.5, 0.5));
  await screen.press('Enter');
  expect(await screensAre(port, 0), 'all of them go when the picture is added');
  await waitFor(page, `!!document.querySelector(${js(tid('chat-composer'))}) && [...document.images].some((img) => img.naturalWidth > 0 && Math.abs(img.naturalWidth / img.naturalHeight - ${w / h}) < 0.02)`, 15000, 'the picture in the composer');
  expect(true, `the picture of ${w} x ${h} stands in the composer`);

  screen = await ask();
  await screen.press('Escape');
  expect(await screensAre(port, 0), 'Esc closes all of them');
  screen = await ask();
  await screen.page.send('Page.crash').catch(() => {});
  expect(await screensAre(port, 0), 'a page that dies takes them along');
  await waitFor(page, `document.body.textContent.includes('Nie udało się zrobić zrzutu ekranu.')`, 5000, 'the word about it');
  // Windows tells of a dead page late, sometimes when the next picture is there already: once is not enough to see that.
  // Every one has an answer of its own: that of the one before may come a moment after its windows are gone.
  let ended = 0;
  await page.evaluate('(window.__answers = [], 0)');
  for (let i = 0; i < 6; i++) {
    await page.evaluate(`(window.mc.takeScreen().then((taken) => { window.__answers[${i}] = taken.fault ?? 'png'; }), 0)`);
    for (const end = Date.now() + 15000; (await screenTargets(port)).length < 2 && Date.now() < end && !await page.evaluate(`window.__answers[${i}]`);) await sleep(50);
    await sleep(300);
    if (await page.evaluate(`window.__answers[${i}]`)) { ended++; await screensAre(port, 0); continue; }
    await (await screenPage(port)).page.send('Page.crash').catch(() => {});
    await screensAre(port, 0);
  }
  expect(ended === 0, `the next one works, each time${ended ? ` (${ended} of 6 ended by themselves)` : ''}`);
  expect(await waitFor(page, `window.__answers.length === 6 && Array.from(window.__answers).every((one) => one === 'failed')`, 5000, 'the answers').then(() => true, () => false), 'and each says that its page died');

  // Again at once: for the user the first one is gone with the key, though its windows still go.
  screen = await ask();
  const before = new Set((await screenTargets(port)).map(({ id }) => id));
  await screen.press('Escape');
  await page.evaluate(`(window.__again = null, window.mc.takeScreen().then((taken) => { window.__again = taken.fault ?? 'png'; }), 0)`);
  let fresh = [];
  for (const end = Date.now() + 15000; fresh.length < 2 && Date.now() < end && !await page.evaluate('window.__again');) fresh = (await screenTargets(port)).filter(({ id }) => !before.has(id));
  expect(fresh.length === 2, `one that is asked for while the last windows go opens too${fresh.length ? '' : ` (${await page.evaluate('window.__again')})`}`);
  if (fresh.length) {
    await (await screenPage(port)).press('Escape');
    await waitFor(page, `window.__again === 'cancelled'`, 10000, 'its end');
  }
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
