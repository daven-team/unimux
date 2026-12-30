// The picture of the screen and the chats around it in the real app (Windows; about a minute): the marks as the agent gets them,
// a message with ten pictures, the small chat, a second one while the first is open, and a chat that is no longer there when its
// picture comes. In Polish and German, in both themes. The app runs off the screen, so the picture is a made-up one and the
// desktop is never read. Pictures: screen-*.png in the shots folder.
//
//   npm run build:check
//   node scripts/verify-screen-chats.mjs
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodePng, pixel } from './caption-lib.mjs';
import { seedChatApp, startChatApp, uiOf } from './chat-app.mjs';
import { bridgeCall, ensureShots } from './real-app.mjs';
import { screenPage, screensAre } from './screen-page.mjs';
import { connectPage, killTree, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const problems = [];
const expect = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail !== '' ? ` - ${js(detail)}` : ''}`); if (!ok) problems.push(what); };
const root = mkdtempSync(join(tmpdir(), 'screen-chats-'));
let child;

/** The front window of the first made-up display (`made_up` in screen_picture/mod.rs), and what its page is painted with. */
const DISPLAY = 1400;
const FRONT = [90, 70, 760, 520];
const WHITE = [255, 255, 255];
const INK = { red: [229, 50, 45], yellow: [255, 210, 31], black: [26, 26, 26] };
const isNear = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 12);

async function shot(page, name) {
  for (const value of ['light', 'dark']) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    await sleep(150);
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(ensureShots(), `screen-${name}-${value}.png`), Buffer.from(data, 'base64'));
  }
  await page.send('Emulation.setEmulatedMedia', { features: [] });
}

async function main() {
  const log = join(root, 'agent.log');
  const seed = seedChatApp(root, { settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' } });
  const app = await startChatApp(seed, { env: { MC_DESK: '1', UNIMUX_FAKE_LOG: log }, onChild: (c) => { child = c; } });
  const { page, port, ui } = app;
  const setting = (change) => page.evaluate(`window.__mc.useStore.getState().update((s) => ({ ...s, settings: { ...s.settings, ...${js(change)} } })), 0`);
  const isIdle = (id) => waitFor(page, `window.mc.chat.list().then((all) => all.some((t) => t.id === ${js(id)} && t.status === 'idle'))`, 60000, 'the end of the turn');
  const start = async (text) => {
    const { thread } = await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text, attachments: [] } });
    await isIdle(thread.id);
    return thread.id;
  };
  const [first, second] = [await start('One'), await start('Two')];
  const pictures = (where = page) => where.evaluate(`document.querySelectorAll(${js(`${tidStart('chat-attach-')} img`)}).length`);
  const has = (count, where = page) => waitFor(where, `(() => { const all = [...document.querySelectorAll(${js(`${tidStart('chat-attach-')} img`)})]; return all.length === ${count} && all.every((img) => img.naturalWidth > 0); })()`, 15000, `${count} pictures in the composer`);
  const said = (text, where = page) => waitFor(where, `document.body.textContent.includes(${js(text)})`, 5000, `the words "${text}"`).then(() => true, () => false);
  const pick = async (from) => {
    await from.click(tid('chat-add'));
    await from.see(tid('chat-add-screen'), 'the row of the menu');
    await from.click(tid('chat-add-screen'));
  };
  const ask = async (from = ui) => {
    await pick(from);
    return screenPage(port, DISPLAY);
  };
  /** The pictures of the message with `text` as the agent got it. */
  const read = (text) => {
    const line = readFileSync(log, 'utf8').split('\n').findLast((one) => one.includes('"image"') && one.includes(text));
    const found = [];
    const look = (value) => {
      if (typeof value === 'string' && value.startsWith('{')) { try { look(JSON.parse(value)); } catch { /* only looks like it */ } }
      if (typeof value !== 'object' || value === null) return;
      if (value.type === 'image' && value.source?.data) found.push(decodePng(Buffer.from(value.source.data, 'base64')));
      else for (const inner of Object.values(value)) look(inner);
    };
    if (line) look(JSON.parse(line));
    return found;
  };
  const got = async (text) => {
    for (const end = Date.now() + 15000; Date.now() < end; await sleep(200)) {
      const found = read(text);
      if (found.length) return found;
    }
    return [];
  };

  // The marks, from the page over the screen to the agent.
  await ui.openThread(first);
  let screen = await ask();
  expect(await screen.text('screen-hint') === 'Zaznacz fragment ekranu albo kliknij okno. Esc zamyka.', 'the hint is Polish', await screen.text('screen-hint'));
  await shot(screen.page, 'begin-pl');
  await screen.click([300, 200]);
  expect(js(await screen.area()) === js(FRONT), 'a click takes the front window', await screen.area());
  await screen.drag([200, 480], [300, 440], [400, 400]);
  await screen.tap('screen-tool-box');
  await screen.tap('screen-color-yellow');
  await screen.drag([500, 150], [600, 200], [780, 300]);
  await screen.tap('screen-tool-pen');
  await screen.tap('screen-color-black');
  await screen.drag([600, 450], [640, 450], [700, 450], [760, 450]);
  await screen.drag([600, 500], [700, 500]);
  await screen.press('z', { ctrl: true });
  await screen.tap('screen-tool-text');
  await screen.tap('screen-color-red');
  await screen.click([560, 380]);
  await screen.page.send('Input.insertText', { text: 'Zażółć' });
  await sleep(150);
  await shot(screen.page, 'marks-pl');
  await screen.press('Enter');
  await screen.tap('screen-add');
  expect(await screensAre(port, 0), 'the pages go when the picture is added');
  await has(1);
  expect(await page.evaluate(`document.activeElement?.closest(${js(tid('chat-composer'))}) !== null`), 'the field has the focus again');
  await shot(page, 'composer-pl');
  await ui.say('What is wrong here?');
  const [sent] = await got('What is wrong here?');
  expect(sent?.width === FRONT[2] && sent.height === FRONT[3], 'the agent gets the window as it was cut', sent && [sent.width, sent.height]);
  if (sent) {
    const at = (x, y) => pixel(sent, x - FRONT[0], y - FRONT[1]).slice(0, 3);
    expect(isNear(at(300, 440), INK.red), 'with the red arrow', at(300, 440));
    expect(isNear(at(640, 150), INK.yellow) && isNear(at(500, 220), INK.yellow), 'the yellow box', [at(640, 150), at(500, 220)]);
    expect(isNear(at(680, 450), INK.black), 'the black line', at(680, 450));
    expect(!isNear(at(650, 500), INK.black), 'without the one that was taken back', at(650, 500));
    const reds = Array.from({ length: 90 * 24 }, (_, i) => at(558 + i % 90, 368 + Math.floor(i / 90))).filter((one) => isNear(one, INK.red)).length;
    expect(reds > 60, 'and the text', reds);
    expect(isNear(at(820, 560), WHITE), 'the rest is as it was', at(820, 560));
  }
  expect(await waitFor(page, `[...document.querySelectorAll(${js(`${tid('chat-list')} img`)})].some((img) => Math.abs(img.naturalWidth / img.naturalHeight - ${FRONT[2] / FRONT[3]}) < 0.02)`, 15000, 'the picture in the message').then(() => true, () => false), 'the picture stands in the message');
  expect(await pictures() === 0, 'and the composer is empty');
  await shot(page, 'message-pl');

  // Another chat is on the screen when the picture comes.
  screen = await ask();
  await ui.openThread(second);
  await screen.click([1380, 860]);
  expect(js(await screen.area()) === js([0, 0, 1400, 880]), 'a click on the desktop takes the whole display', await screen.area());
  await screen.press('Enter');
  await screensAre(port, 0);
  await sleep(500);
  expect(await pictures() === 0, 'the picture does not go to the chat that is on the screen now');
  await ui.openThread(first);
  expect(await has(1).then(() => true, () => false), 'but to the one it was asked for from');

  // Ten.
  for (let count = 2; count <= 10; count++) {
    screen = await ask();
    await screen.drag([100 + count * 10, 100], [300, 200], [600, 300 + count * 10]);
    await screen.press('Enter');
    await has(count);
  }
  await shot(page, 'ten-pl');
  await pick(ui);
  expect(await said('W jednej wiadomości może być najwyżej tyle obrazów: 10.'), 'the eleventh is refused before anything is drawn');
  expect(await screensAre(port, 0, 1000), 'and nothing lies over the screen');
  await ui.say('Ten of them');
  const ten = await got('Ten of them');
  expect(ten.length === 10 && ten.slice(1).every(({ width, height }, i) => width === 500 - (i + 2) * 10 && height === 200 + (i + 2) * 10), 'the agent gets ten, in their order', ten.map(({ width, height }) => [width, height]));

  // The small chat, in German and in light.
  await setting({ language: 'de', appearance: { theme: 'light' } });
  // A chat opens in the dock, and in the main window while there is none. The dock waits until nobody types or clicks on this
  // computer, at most half a minute.
  let look;
  for (const end = Date.now() + 60000; !(look = await bridgeCall(page.evaluate, 'desk', { look: true })).dock?.visible && Date.now() < end;) await sleep(200);
  expect(look.dock?.visible, 'the dock is there');
  await page.evaluate(`window.mc.desk.openAttention(${js({ kind: 'thread', threadId: second })}).then(() => 0)`);
  const smallTarget = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.url.includes('desk-chat.html'));
  for (const end = Date.now() + 20000; !await smallTarget() && Date.now() < end;) await sleep(50);
  const small = await connectPage(port, { match: (await smallTarget())?.id, timeoutMs: 5000 });
  const smallUi = uiOf(small);
  await smallUi.see(tid('chat-add'), 'the small chat');
  screen = await ask(smallUi);
  expect(await screen.text('screen-hint') === 'Wähle einen Bereich aus oder klicke auf ein Fenster. Esc schließt.', 'the hint is German', await screen.text('screen-hint'));
  expect(await screen.page.evaluate(`matchMedia('(prefers-color-scheme: light)').matches`), 'the page has the theme of the settings');
  await pick(ui);
  expect(await said('Ein Bildschirmfoto ist bereits geöffnet.'), 'the main window says that one is open');
  await screen.drag([700, 100], [900, 300], [1300, 700]);
  await shot(screen.page, 'area-de');
  expect(await screen.page.evaluate(`(() => { const bar = document.querySelector(${js(tid('screen-bar'))}).getBoundingClientRect(); return bar.left >= 0 && bar.right <= innerWidth && [...document.querySelectorAll(${js(`${tid('screen-bar')} button`)})].every((b) => b.scrollWidth <= b.clientWidth + 1); })()`), 'the bar is whole in German');
  await screen.tap('screen-add');
  await has(1, small);
  expect(await small.evaluate(`document.documentElement.dataset.windowShown !== 'false'`), 'the small chat is still open, with the picture');
  await shot(small, 'small-de');

  screen = await ask(smallUi);
  await small.evaluate('window.mc.desk.closeChat().then(() => 0)');
  await waitFor(small, `document.documentElement.dataset.windowShown === 'false'`, 5000, 'the closed small chat');
  await screen.drag([100, 100], [200, 200], [400, 300]).catch(() => {});
  await screen.press('Enter').catch(() => {});
  expect(await screensAre(port, 0), 'the small chat was closed meanwhile: the pages go all the same');
  await page.evaluate(`window.mc.desk.openAttention(${js({ kind: 'thread', threadId: second })}).then(() => 0)`);
  await waitFor(small, `document.documentElement.dataset.windowShown === 'true'`, 5000, 'the small chat again');
  await has(2, small);
  expect(true, 'and it has the picture when it is opened again');
  await smallUi.say('From the small one');
  expect((await got('From the small one')).length === 2, 'the agent gets what the small chat sent');

  // A chat that is archived meanwhile.
  await ui.openThread(first);
  screen = await ask();
  await app.chat.call('archive', first, true);
  await screen.drag([100, 100], [200, 200], [400, 300]);
  await screen.press('Enter');
  expect(await screensAre(port, 0), 'the chat was archived meanwhile: the pages go');
  await ui.openThread(second);
  screen = await ask();
  await screen.press('Escape');
  expect(await screensAre(port, 0), 'and the next one works');

  const errors = existsSync(join(seed.dataDir, 'crash.log')) ? readFileSync(join(seed.dataDir, 'crash.log'), 'utf8').split('\n').filter((line) => /^\S+ (error|fatal) |renderer|refused|picture of the screen/.test(line)) : [];
  expect(errors.length === 0, 'nothing in crash.log', errors.slice(0, 3));
}

try {
  await main();
} catch (error) {
  problems.push(error.message);
  console.error(error);
} finally {
  if (child) await killTree(child);
  await sleep(500);
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(problems.length ? `FAILED: ${problems.length}` : 'all good');
process.exit(problems.length ? 1 : 0);
