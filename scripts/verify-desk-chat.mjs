// The small chat on the desktop in the real app (Windows): it grows out of the dock on an off-screen desktop, shows a request
// whole, takes the answer, hands a text to the main window and comes back at once. Nothing shows up where somebody works.
//
//   npm run build:check
//   node scripts/verify-desk-chat.mjs
//   node scripts/verify-desk-chat.mjs --slow     also waits the five minutes after which a closed one is gone
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedChatApp, startChatApp, uiOf } from './chat-app.mjs';
import { processTree } from './cli-guard.mjs';
import { bridgeCall, ensureShots } from './real-app.mjs';
import { connectPage, killTree, sleep, waitExit, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const problems = [];
const expect = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };

const root = mkdtempSync(join(tmpdir(), 'desk-chat-'));
let child;

/** The private memory of every process of the app in MiB. */
function memory() {
  const ids = processTree(child.pid).map(({ pid }) => pid);
  const rows = [JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Where-Object { @(${ids}) -contains $_.ProcessId } | ForEach-Object { @{ pid = $_.ProcessId; memory = $_.PrivatePageCount / 1MB } })`], { encoding: 'utf8', windowsHide: true }))].flat();
  return new Map(rows.map(({ pid, memory: mib }) => [pid, mib]));
}

async function shot(page, name, width = 368, height = 548) {
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
  await sleep(400);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  const file = join(ensureShots(), name);
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`     ${file}`);
}

/** What of the elements is not whole on the screen of the page. */
const cut = (selector) => `[...document.querySelectorAll(${js(selector)})].filter((el) => {
  const r = el.getBoundingClientRect();
  return r.width === 0 || r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight || el.scrollWidth > el.clientWidth + 1;
}).map((el) => el.dataset.testid)`;

/** The field over any program. The key itself belongs to the person at this computer: the bridge says that it was pressed. */
async function quickQuestion(page, small, ui, desk) {
  expect((await desk()).quickKey === 'Alt+Shift+Space', 'the key of the settings is the one the app wants');
  const press = () => bridgeCall(page.evaluate, 'desk', { quick: true });
  const isShown = (is) => waitFor(small, `document.documentElement.dataset.windowShown === '${is}'`, 5000, `the small chat ${is ? 'again' : 'closed'}`);
  /** The page is whole in its window, and the window no higher than it has to be. */
  const fits = async (what) => {
    const read = () => small.evaluate(`(() => { const r = document.querySelector(${js(tid('desk-chat'))}).getBoundingClientRect(); return [Math.ceil(r.height), innerHeight, innerWidth, document.documentElement.scrollWidth]; })()`);
    let now;
    for (const end = Date.now() + 3000; (now = await read())[1] - now[0] > 8 || now[0] > now[1];) { if (Date.now() > end) break; await sleep(50); }
    expect(now[0] <= now[1] && now[1] - now[0] <= 8 && now[3] <= now[2], `${what}: the page is ${now[0]} high in a window of ${now[1]}`);
    return now;
  };
  const from = Date.now();
  await press();
  await isShown(true);
  await ui.see(tid('quick-ask'), 'the field for a quick question');
  console.log(`     the field is there ${Date.now() - from} ms after the key`);
  const [, height, width] = await fits('one line');
  await shot(small, 'quick-ask-de.png', width, height);
  await small.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await shot(small, 'quick-ask-light-de.png', width, height);
  await small.send('Emulation.setEmulatedMedia', { features: [] });
  await small.send('Emulation.clearDeviceMetricsOverride');
  expect(await small.evaluate(`document.activeElement === document.querySelector(${js(tid('chat-composer'))})`), 'the field has the keyboard in it');
  await ui.write('Was bedeutet diese Meldung?\nUnd was mache ich damit?\nBitte kurz.');
  const [, tall] = await fits('three lines');
  expect(tall > height, 'it grows with the text');
  await ui.click(tid('quick-ask-agent'));
  await ui.see(tid('context-menu'), 'the agents');
  await waitFor(small, 'innerHeight > 300', 3000, 'room for the menu');
  await sleep(400);
  const cutOff = await small.evaluate(`(() => { const r = document.querySelector(${js(tid('context-menu'))}).getBoundingClientRect(); return r.top < 0 || r.bottom > innerHeight; })()`);
  expect(!cutOff, 'the menu is whole');
  await shot(small, 'quick-ask-menu-de.png', width, await small.evaluate('innerHeight'));
  await small.send('Emulation.clearDeviceMetricsOverride');
  await ui.press('Escape', 27);
  await ui.gone(tid('context-menu'), 'menu');
  await fits('after the menu');
  await press();
  await isShown(false);
  expect(true, 'the key closes it');
  await press();
  await isShown(true);
  expect((await small.evaluate(`document.querySelector(${js(tid('chat-composer'))})?.value`)).startsWith('Was bedeutet'), 'what was typed is still there');
  await ui.click(tid('chat-send'));
  await ui.gone(tid('quick-ask'), 'field alone');
  await waitFor(small, 'innerHeight > 500', 5000, 'the room of a chat');
  await ui.see(tid('small-chat-name'), 'the ordinary small chat');
  const request = await ui.request();
  await shot(small, 'quick-ask-answer-de.png', width, await small.evaluate('innerHeight'));
  await small.send('Emulation.clearDeviceMetricsOverride');
  await press();
  await isShown(false);
  await press();
  await isShown(true);
  await ui.see(tid(`approval-card-${request}`), 'the request once more').catch(async (error) => { await shot(small, 'quick-ask-failed.png'); console.log(await page.evaluate(`window.mc.chat.list().then((all) => JSON.stringify(all.map(({ id, isMain, status, projectId, agentRef }) => ({ id, isMain, status, projectId, agentRef }))))`)); throw error; });
  expect(!await ui.has(tid('quick-ask')), 'a chat that asks the user something is there whole');
  // An answer right after the opening does not count: it may have been meant for what was there before.
  await sleep(1000);
  await ui.click(`${tid(`approval-card-${request}`)} [aria-keyshortcuts="Enter"]`);
  const mains = () => page.evaluate(`window.mc.chat.list().then((all) => all.filter((t) => t.isMain).map(({ id, status }) => [id, status]))`);
  await waitFor(page, `window.mc.chat.list().then((all) => all.some((t) => t.isMain && t.status === 'idle'))`, 60000, 'the end of the turn');
  const [[main]] = await mains();
  await press();
  await isShown(false);
  await press();
  await isShown(true);
  await ui.see(tid('quick-ask'), 'only the field again');
  await fits('the next question');
  await ui.write('Und jetzt?');
  await ui.click(tid('chat-send'));
  await ui.gone(tid('quick-ask'), 'field alone');
  await waitFor(small, `document.querySelector(${js(tid('chat-list'))})?.textContent.includes('Was bedeutet')`, 15000, 'the first question over the second');
  expect(js((await mains()).map(([id]) => id)) === js([main]), 'both questions are in the main chat of the agent');
  await small.evaluate('window.mc.desk.closeChat().then(() => 0)');
  await isShown(false);
}

async function main() {
  const seed = seedChatApp(root, { settings: { language: 'de', agentModeIntroDismissed: true, agentModeNoticeSeen: true } });
  const app = await startChatApp(seed, { env: { MC_DESK: '1', UNIMUX_FAKE_SCENARIO: 'approval' }, onChild: (c) => { child = c; } });
  const { page } = app;
  const targets = async () => (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json();
  const target = async () => (await targets()).find((t) => t.url.includes('desk-chat.html'));
  const { thread } = await app.chat.call('start', { projectId: seed.projectId, provider: 'claude', permission: 'ask', initialMessage: { text: 'Prüfe bitte die Preise', attachments: [] } });
  await waitFor(page, `window.mc.chat.list().then((all) => all.some((t) => t.id === ${js(thread.id)} && t.status === 'needsYou'))`, 60000, 'the request of the agent');
  // A chat opens in the dock: without it, it would open in the main window.
  const desk = () => bridgeCall(page.evaluate, 'desk', { look: true });
  let look;
  for (const end = Date.now() + 60000; !(look = await desk()).dock?.visible && Date.now() < end;) await sleep(200);
  expect(look.dock?.visible, 'the dock is there');
  const before = memory();

  const open = async (target) => page.evaluate(`window.mc.desk.openAttention(${js(target)}).then(() => 0)`);
  let from = Date.now();
  await open({ kind: 'thread', threadId: thread.id });
  let found;
  for (const end = Date.now() + 15000; !(found = await target()) && Date.now() < end;) await sleep(20);
  const small = await connectPage(app.port, { match: found?.id, timeoutMs: 5000 });
  const ui = uiOf(small);
  await ui.see(tid('small-chat-name'), 'the small chat');
  const first = Date.now() - from;
  const started = await small.evaluate('Math.round(performance.now())');
  console.log(`     the first opening: ${first} ms from the click, ${started} ms of them the page`);
  const errors = [];
  small.onEvent(({ method, params }) => { if (method === 'Runtime.exceptionThrown') errors.push(js(params).slice(0, 300)); });
  await small.send('Runtime.enable');

  const request = await ui.request().catch(async (error) => { await shot(small, 'desk-chat-failed.png'); throw error; });
  await shot(small, 'desk-chat-ask-de.png');
  const answers = `${tid(`approval-card-${request}`)} button`;
  expect((await small.evaluate(cut(answers))).length === 0, `every answer is whole at 368 px in German (${js(await small.evaluate(cut(answers)))})`);
  expect(await ui.has(tid('chat-composer')), 'with the field under it');
  await shot(small, 'desk-chat-ask-small.png', 368, 408);
  expect((await small.evaluate(cut(answers))).length === 0, `and on a low screen (${js(await small.evaluate(cut(answers)))})`);
  await small.send('Emulation.clearDeviceMetricsOverride');

  await ui.click(`${tid(`approval-card-${request}`)} [aria-keyshortcuts="Enter"]`);
  await ui.gone(tid(`approval-card-${request}`), 'card');
  await waitFor(page, `window.mc.chat.list().then((all) => all.some((t) => t.id === ${js(thread.id)} && t.status === 'idle'))`, 60000, 'the end of the turn');
  await waitFor(small, `document.querySelector(${js(tid('chat-list'))})?.textContent.length > 40`, 15000, 'the answer in the small chat');
  await shot(small, 'desk-chat-answer-de.png');
  const pages = memory();
  const own = [...pages].filter(([pid]) => !before.has(pid)).map(([, mib]) => mib);
  expect(own.length > 0 && Math.max(...own) <= 90, `it costs ${own.map((mib) => mib.toFixed(1)).join(' + ')} MiB of 90`);

  await ui.write('Noch nicht gesendet');
  expect(await small.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'nothing is wider than the window');
  await ui.click(tid('small-chat-more'));
  await ui.click(tid('small-chat-to-main'));
  await waitFor(page, `document.querySelector(${js(tid('chat-composer'))})?.value === 'Noch nicht gesendet'`, 30000, 'the text in the main window');
  expect(await small.evaluate(`document.querySelector(${js(tid('chat-composer'))})?.value`) === '', 'the text went to the main window and is nowhere twice');
  await waitFor(small, `document.documentElement.dataset.windowShown === 'false'`, 5000, 'the closed small chat');

  await small.evaluate(`window.mc.on('desk:chatOpen', () => requestAnimationFrame(() => { window.__drawnAt = Date.now(); })), 0`);
  const times = [];
  for (let i = 0; i < 5; i++) {
    from = Date.now();
    await open({ kind: 'thread', threadId: thread.id });
    await waitFor(small, `document.documentElement.dataset.windowShown === 'true'`, 5000, 'the small chat again');
    times.push(await waitFor(small, 'window.__drawnAt', 5000, 'the picture of it') - from);
    await small.evaluate('window.__drawnAt = 0');
    await small.evaluate('window.mc.desk.closeChat().then(() => 0)');
    await waitFor(small, `document.documentElement.dataset.windowShown === 'false'`, 5000, 'the closed small chat');
  }
  console.log(`     opened again in ${times.join(', ')} ms`);

  await open({ kind: 'newChat', agentRef: 'builtin:claude' });
  await ui.see(tid('chat-welcome'), 'the empty chat');
  await shot(small, 'desk-chat-new-de.png');
  await small.send('Emulation.clearDeviceMetricsOverride');
  await ui.click(tid('small-chat-chats'));
  await ui.see(tid(`small-chat-thread-${thread.id}`), 'the last chats');
  await shot(small, 'desk-chat-chats-de.png');
  await ui.press('Escape', 27);
  await ui.gone(tid('small-chat-all'), 'menu');
  await open({ kind: 'newChat' });
  await ui.see(tid('small-chat-choose'), 'the list of agents');
  await shot(small, 'desk-chat-choose-de.png');
  await small.send('Emulation.clearDeviceMetricsOverride');
  await ui.press('Escape', 27);
  await waitFor(small, `document.documentElement.dataset.windowShown === 'false'`, 5000, 'Escape closes it');
  expect(true, 'Escape closes the menu, then the window');

  await quickQuestion(page, small, ui, desk);

  if (process.argv.includes('--slow')) {
    await sleep(4.5 * 60000);
    expect(!!await target(), 'a closed one is kept');
    await sleep(60000);
    expect(!await target(), 'and gone after five minutes');
  }
  expect(errors.length === 0, `no error in the page (${errors.slice(0, 2).join(' | ')})`);
  const log = readFileSync(join(seed.dataDir, 'crash.log'), 'utf8').split('\n').filter((line) => /^\S+ (error|fatal) |renderer|refused/.test(line));
  expect(log.length === 0, `nothing in crash.log (${log.slice(0, 3).join(' | ')})`);
}

try {
  await main();
} catch (error) {
  problems.push(error.message);
  console.error(error);
} finally {
  if (child && await waitExit(child, 100) === null) killTree(child);
  if (child) await waitExit(child, 10000);
  await sleep(1000);
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(problems.length ? `${problems.length} problems` : 'the small chat: ok');
process.exit(problems.length ? 1 : 0);
