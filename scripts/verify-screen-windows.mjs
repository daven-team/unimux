// The windows of the picture of the screen as real windows (Windows; half a minute): over everything, with the keyboard, gone with
// Esc, with a page that dies and with an app that is killed, and the windows of unimux as they were after each. The app runs on
// a Win32 desktop of its own (own-desktop.mjs), so nobody sees or feels any of it, and with MC_FAKE_SCREEN, so the pixels are
// painted: the displays, the windows and the marks that keep ours out of a picture are the real ones, the screen is never read.
// Not here: another program that comes to the front, which Windows tells nobody on such a desktop.
//
//   npm run build:check
//   node scripts/verify-screen-windows.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { uiOf } from './chat-app.mjs';
import { DeskRun, until } from './desk-app.mjs';
import { fakeProvidersDir } from './fake-providers.mjs';
import { ScreenPage, screenPage, screenTargets, screensAre } from './screen-page.mjs';
import { appBinary, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

// A build that does not know the switch would read the real screen.
if (!readFileSync(appBinary()).includes('MC_FAKE_SCREEN')) {
  console.log('SKIP: this build does not know MC_FAKE_SCREEN and would take a picture of the real screen');
  process.exit(0);
}

const js = JSON.stringify;
const VIEWS = JSON.parse(readFileSync(join(import.meta.dirname, '../test/fixtures/desk-views.json'), 'utf8'));
const [WM_KEYDOWN, WM_KEYUP, WM_CHAR, ESC] = [0x100, 0x101, 0x102, 27];
const problems = [];
const expect = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail !== '' ? ` - ${js(detail)}` : ''}`); if (!ok) problems.push(what); };
const run = new DeskRun({ settings: { language: 'pl', agentModeIntroDismissed: true, agentModeNoticeSeen: true, appMode: 'agent' } });

try {
  await run.start({ env: { MC_FAKE_SCREEN: '1', MC_FAKE_PROVIDERS: await fakeProvidersDir() } });
  const { desktop, page, port, app } = run;
  const ui = uiOf(page);
  await ui.openAgentMode();
  await ui.newFrom();
  await ui.see(tid('chat-add'), 'the composer of a new chat');
  /** What is on the desktop, the top one first; Windows keeps two empty ones there. */
  const windows = async () => (await desktop.ask('windows')).filter(({ place: [, , width, height] }) => width > 0 && height > 0);
  const main = (await windows()).find((one) => one.process === app && one.place[2] > 700);
  const mainNow = async () => (await windows()).find((one) => one.window === main.window);
  const isAsBefore = (now) => !!now && now.affinity === 0 && !now.cloaked && js(now.place) === js(main.place);
  const behind = await desktop.ask('mine');
  await run.hold(VIEWS.dock.agents);
  const { dock } = await run.look((look) => look.dock?.visible);
  expect(dock?.visible, 'the dock is there');
  const [x, y, width, height] = dock?.rect ?? [0, 0, 0, 0];
  const atDock = () => desktop.ask('hit', x + width - 28 * dock.scale, y + height / 2);
  expect(await atDock() === dock.window, 'and the pointer finds it');

  const ask = async () => {
    const before = new Set((await windows()).map((one) => one.window));
    await ui.click(tid('chat-add'));
    await ui.see(tid('chat-add-screen'), 'the row of the menu');
    await ui.click(tid('chat-add-screen'));
    const screen = await screenPage(port);
    const count = (await until(() => screenTargets(port), (all) => all.length > 0)).length;
    // Its window comes up a moment after its page has drawn.
    const over = await until(async () => (await windows()).filter((one) => one.process === app && !before.has(one.window) && one.onTop), (all) => all.length >= count);
    return { screen, over };
  };
  const goneIn = async (what) => {
    expect(await screensAre(port, 0), `${what}: the windows over the screen are gone`);
    const now = await until(mainNow, isAsBefore, 3000);
    expect(isAsBefore(now), `${what}: the window of unimux is where it was, in every picture again`, now ?? null);
  };

  // Over everything, with the keyboard.
  let { screen, over } = await ask();
  const all = await windows();
  expect(over.length > 0 && all.slice(0, over.length).every((one) => over.some(({ window }) => window === one.window)), 'the pictures lie over everything', all.map(({ window, class: name }) => [window, name]));
  expect(over.every(({ place, affinity, cloaked }) => place[2] >= 800 && affinity === 0 && !cloaked), 'each fills a display', over);
  const size = await screen.size();
  expect(over.some(({ place }) => place[2] === size[0] && place[3] === size[1]), 'pixel for pixel', [size, over.map(({ place }) => place)]);
  const hit = await atDock();
  expect(over.some(({ window }) => window === hit), 'over the dock too', [hit, dock]);
  expect(isAsBefore(await mainNow()), 'the window of unimux is there again while they are open', await mainNow());
  const keys = await until(() => desktop.ask('keys', main.window), ({ active }) => over.some(({ window }) => window === active), 3000);
  expect(over.some(({ window }) => window === keys.active), 'one of them has the keyboard', keys);

  // A click takes the window of the other program.
  const other = all.find(({ window }) => window === behind);
  const holder = over.find(({ place }) => place[0] <= other.place[0] + 40 && place[1] <= other.place[1] + 40);
  for (const { id } of await screenTargets(port)) {
    const one = new ScreenPage((await run.pageAt(id)));
    if ((await one.size())[0] !== holder.place[2]) continue;
    await one.click([other.place[0] + 40 - holder.place[0], other.place[1] + 40 - holder.place[1]]);
    const area = await one.area();
    expect(!!area && Math.abs(area[2] - other.place[2]) <= 20 && Math.abs(area[3] - other.place[3]) <= 20, 'a click takes the window of the other program', [area, other.place]);
    await one.press('Escape');
    break;
  }

  // Esc, as the keyboard sends it.
  const type = async (message, key) => desktop.ask('post', (await desktop.ask('keys', main.window)).focus, message, key, 1);
  await type(WM_KEYDOWN, ESC);
  await type(WM_KEYUP, ESC).catch(() => {});
  await goneIn('Esc');
  const back = await until(() => desktop.ask('keys', main.window), ({ active }) => active === main.window, 3000);
  expect(back.active === main.window, 'the window that asked has the keyboard again', back);
  await waitFor(page, `document.activeElement === document.querySelector(${js(tid('chat-composer'))})`, 3000, 'the focus in the field').catch(() => {});
  await type(WM_CHAR, 'x'.charCodeAt(0));
  expect(await waitFor(page, `document.querySelector(${js(tid('chat-composer'))}).value === 'x'`, 3000, 'the letter').then(() => true, () => false), 'and what is typed goes into the field');
  expect(await page.evaluate(`!document.querySelector(${js(tid('toast'))})`), 'without a word about a failure');

  // A page that dies.
  ({ screen } = await ask());
  await screen.page.send('Page.crash').catch(() => {});
  await goneIn('a page that dies');
  expect(await waitFor(page, `document.body.textContent.includes('Nie udało się zrobić zrzutu ekranu.')`, 5000, 'the word about it').then(() => true, () => false), 'and the chat says so');

  // An app that is killed.
  ({ over } = await ask());
  process.kill(app);
  const left = await until(async () => (await windows()).filter((one) => one.process === app || over.some(({ window }) => window === one.window)), (list) => list.length === 0, 10000);
  expect(left.length === 0, 'an app that is killed leaves no window over the screen', left);
  expect(await desktop.ask('hit', other.place[0] + 40, other.place[1] + 40) === behind, 'and the pointer finds the other program');
} catch (error) {
  problems.push(error.message);
  console.error(error);
} finally {
  await sleep(300);
  await run.clean();
}
console.log(problems.length ? `FAILED: ${problems.length}` : 'all good');
process.exit(problems.length ? 1 : 0);
