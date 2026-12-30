// Real-app check of the Dashboard (1.3.0, plan 11 DB-2.6) on the `check` build: a scratch data dir that has the cards of
// test/fixtures/dashboard/dashboard-v1-rich.json already, a scratch home, a fake Claude in one cell without a role (no model
// calls) and the official MCP SDK client with the token of that cell; the window stays off screen. It checks, in order, that:
//   1. the code of the Dashboard is not loaded before the page is opened;
//   2. `dashboard add` puts a card on the page, next to the saved ones;
//   3. the grip in its corner resizes it (one stored change), Escape gives the old size back and an arrow key does it too;
//   4. `setRefresh` shows the command, the program behind it and the script itself, and answers when the user allows them;
//   5. the script then writes its value on the card;
//   6. a changed script does not run: the card needs a new consent, the question says what changed, and Deny keeps the value;
//   7. the scripts in "..." of the page list it, and the pause of every script there stops an allowed one;
//   8. a card the user removes is gone for its agent too;
//   9. a Markdown page an agent makes gets a tab: its chart is drawn, its remote picture is only named and its link asks first;
//  10. nothing is new in the real profile.
//
//   npm run build:check && node scripts/verify-dashboard.mjs        (--keep leaves the scratch folder for inspection)
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { removeScratch } from './app-env.mjs';
import { connectEval } from './eval-bridge.mjs';
import { ROOT, killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { connectPage, freePort, launchApp, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const win = process.platform === 'win32';
const mac = process.platform === 'darwin';
const keep = process.argv.includes('--keep');
const FIXTURE = join(ROOT, 'test', 'fixtures', 'dashboard', 'dashboard-v1-rich.json');
const CELL = 'dash-agent';
const TITLE = 'Pliki';
const SCRIPT = '.unimux/dashboard/count.js';
const COUNT_3 = "console.log(JSON.stringify({value: 3, caption: 'files'}))";
/** Prints another value and leaves a file, so a run is seen even when its result is not. */
const COUNT_4 = "require('fs').writeFileSync('ran-4.txt', ''); console.log(JSON.stringify({value: 4, caption: 'files'}))";
const NODE = join(dirname(process.execPath), win ? 'node.exe' : 'node');

requireBuild();

const scratch = mkdtempSync(join(tmpdir(), 'unimux-dashboard-'));
const dataDir = join(scratch, 'data');
const agents = join(scratch, 'fake-agents');
const project = join(scratch, 'project');
const scriptFile = join(project, SCRIPT);
const ranChanged = join(project, 'ran-4.txt');
const cellConfig = join(dataDir, 'mcp', `${CELL}.json`);
for (const dir of [join(dataDir, 'dashboard'), agents, dirname(scriptFile)]) mkdirSync(dir, { recursive: true });

function seed() {
  // A fake Claude Code: `--version` answers like the real one, anything else just stays at the prompt.
  writeFileSync(join(agents, win ? 'claude.cmd' : 'claude'), win
    ? '@echo off\r\nif "%~1"=="--version" goto ver\r\necho unimux-fake-claude-ready\r\nping -n 100000 127.0.0.1 >nul\r\nexit /b 0\r\n:ver\r\necho 2.1.310 (Claude Code)\r\n'
    : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.310 (Claude Code)"; exit 0; fi\necho unimux-fake-claude-ready\nsleep 100000\n');
  if (!win) chmodSync(join(agents, 'claude'), 0o755);
  copyFileSync(FIXTURE, join(dataDir, 'dashboard', 'dashboard-v1.json'));
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: 'p',
    projects: [{ id: 'p', name: 'Dashboard', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
      id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] },
      cells: [{ id: CELL, name: 'Agent', profileId: 'claude' }],
    }] }],
    profiles: [{ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }],
    snippets: [], presets: [], notes: [],
    settings: { language: 'pl', agentModeIntroDismissed: true, fontSize: 13, notifications: false, shell: win ? 'cmd' : 'bash', lastProfileId: 'claude', backgroundLoad: 'off' },
  }));
}

const PAGE_LINK = 'https://example.com/raport';
const PAGE_IMAGE = 'https://example.com/logo.png';
const PAGE = [
  '# Raport', `[Szczegóły](${PAGE_LINK})`, `![logo](${PAGE_IMAGE})`, '```chart\ntype: bar\nday,n\nmon,3\ntue,5\n```',
].join('\n\n');

// ── the app ──
let child = null;
let page = null;
let client = null;
const ev = (expression) => page.evaluate(expression);
const element = (id) => `document.querySelector(${js(tid(id))})`;
const present = (id) => ev(`!!${element(id)}`);
const textOf = (id) => ev(`${element(id)}?.textContent ?? ''`);
const until = (expression, label, ms = 15000) => waitFor(page, expression, ms, label);
const ok = (line) => console.log(`ok   ${line}`);

async function press(id) {
  await until(`!!${element(id)} && !${element(id)}.disabled`, id);
  await ev(`(${element(id)}.click(), true)`);
}

async function openDashboard() {
  await until(`!!${element('rail-more')} || !!${element('rail-tile-dashboard')}`, 'the rail');
  // A click on the tile of the page in front, or on its row under "...", would close it.
  const [lit, value] = await present('rail-tile-dashboard') ? ['rail-tile-dashboard', 'aria-pressed="true"'] : ['rail-more', 'aria-current="page"'];
  if (await present('dashboard-view') && await ev(`${element(lit)}?.matches(${js(`[${value}]`)}) === true`)) return;
  if (await present('rail-tile-dashboard')) await press('rail-tile-dashboard');
  else { await press('rail-more'); await press('rail-more-dashboard'); }
  await until(`!!${element('dashboard-view')}`, 'the Dashboard');
}

const dashboardChunk = () => ev("performance.getEntriesByType('resource').some((e) => /DashboardView/.test(e.name))");
const refreshNow = (id) => ev(`window.mc.dashboard.refreshNow(${js(id)})`);

/** A call of the `dashboard` tool: its JSON answer, or throws with the tool's error text. */
async function dashboard(args) {
  const r = await client.callTool({ name: 'dashboard', arguments: args }, undefined, { timeout: 180000 });
  if (r.isError) throw new Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
}

async function connectMcp() {
  const info = await until('window.mc.getMcpInfo().then((i) => i.running && i)', 'the MCP server', 30000);
  for (const end = Date.now() + 30000; !existsSync(cellConfig); await sleep(200)) if (Date.now() > end) throw new Error('no MCP config of the cell');
  const { Authorization } = JSON.parse(readFileSync(cellConfig, 'utf8')).mcpServers.unimux.headers;
  client = new Client({ name: 'verify-dashboard', version: '1' }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(info.url), { requestInit: { headers: { Authorization } } }));
}

/** The mouse at a point of the window: a real one over DevTools, on a Mac the events of one. */
async function mouse(type, { x, y }) {
  const buttons = type === 'up' ? 0 : 1;
  if (page.send) {
    const name = { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type];
    await page.send('Input.dispatchMouseEvent', { type: name, x, y, button: 'left', buttons, clickCount: type === 'move' ? 0 : 1 });
  } else {
    await ev(`(document.elementFromPoint(${x}, ${y}) ?? document.body).dispatchEvent(new PointerEvent(${js(`pointer${type}`)}, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, clientX: ${x}, clientY: ${y}, buttons: ${buttons} })) || true`);
  }
}

/** Drags the grip of a card down by `rows` rows of the grid (136 px and a gap of 16) and holds it; answers where it is. */
async function dragGrip(cardId, rows) {
  const grip = element(`dashboard-grip-${cardId}`);
  // A card that was moved glides to its place, away from under the scrolled page: until the grip stands still where it can be hit.
  let from = null;
  for (let still = 0, tries = 0; still < 3; tries++) {
    assert(tries < 100, 'the grip never stood still in the window');
    const now = await ev(`(() => { const b = ${grip}.getBoundingClientRect(); const at = { x: b.left + b.width / 2, y: b.top + b.height / 2 }; return { ...at, isHit: ${grip}.contains(document.elementFromPoint(at.x, at.y)) }; })()`);
    if (!now.isHit) await ev(`(${grip}.scrollIntoView({ block: 'center' }), true)`);
    still = now.isHit && from?.x === now.x && from.y === now.y ? still + 1 : 0;
    from = { x: now.x, y: now.y };
    await sleep(100);
  }
  if (page.send) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...from });
  await mouse('down', from);
  const at = { ...from };
  for (let i = 1; i <= 8; i++) {
    at.y = from.y + (rows * 152 * i) / 8;
    await mouse('move', at);
    await sleep(30);
  }
  await sleep(400);
  return at;
}

const questionShown = `!!${element('consent-dialog')} && !!${element('consent-file-text')}`;
/** The open question: its heading, its whole text and the script it shows. */
const question = async () => ({
  heading: await ev(`${element('consent-dialog')}.querySelector('h2').textContent`),
  text: await textOf('consent-dialog'),
  script: await textOf('consent-file-text'),
});
async function answer(id, label) {
  assert.equal(await textOf(id), label);
  await press(id);
  await until(`!${element('consent-dialog')}`, 'the question closed', 5000);
}

/** Asks for the refresh and waits for the question; `answered` settles when the agent gets its answer. */
async function askForRefresh(cardId) {
  const answered = dashboard({ action: 'setRefresh', cardId, argv: ['node', SCRIPT], everySeconds: 60 });
  const early = answered.then((a) => { throw new Error(`setRefresh answered without a question: ${js(a)}`); });
  await Promise.race([until(questionShown, 'the question about the script'), early]);
  return { answered };
}

async function run() {
  seed();
  const port = await freePort();
  const PATH = [agents, dirname(NODE), process.env.PATH ?? ''].join(delimiter);
  child = launchApp({ dataDir, scratch, port: mac ? undefined : port, extraEnv: { PATH, ...(mac ? { MC_EVAL_PORT: String(port) } : {}) } });
  page = await (mac ? connectEval : connectPage)(port, { timeoutMs: 60000 });
  await until('window.__mc?.useStore?.getState?.().ready === true', 'renderer ready', 60000);
  await connectMcp();

  assert.equal(await dashboardChunk(), false, 'DashboardView was loaded at the start');
  ok('the Dashboard is not loaded before it is opened');

  const { cardId } = await dashboard({ action: 'add', title: TITLE, request: 'pokaż liczbę plików', size: 'small', body: { kind: 'stat', value: 7 } });
  assert.ok(cardId, 'add answered no cardId');
  const card = `dashboard-card-${cardId}`;
  /** Whether the card shows this value. */
  const shows = (value) => `!!${element(card)}?.querySelector(${js(`[title="${value}"]`)})`;
  await openDashboard();
  await until(shows(7), 'the value of the new card');
  // Without this the first step could pass because the chunk has another name.
  assert.equal(await dashboardChunk(), true, 'the open Dashboard has no DashboardView chunk');
  const saved = JSON.parse(readFileSync(FIXTURE, 'utf8')).cards.map((c) => c.id);
  const missing = [];
  for (const id of saved) if (!(await present(`dashboard-card-${id}`))) missing.push(id);
  assert.deepEqual(missing, [], 'saved cards that are not shown');
  ok(`a card an agent adds shows its value, next to ${saved.length} saved cards`);

  const rowsShown = () => ev(`${element(card)}.closest('[data-card]').style.gridRow`);
  const revision = () => ev('window.mc.dashboard.get().then((d) => d.revision)');
  // At the end of the page the drag would leave the window, which scrolls the page.
  await ev(`window.mc.dashboard.userChange({ kind: 'move', id: ${js(cardId)}, position: 0 }).then(() => true)`);
  await until(`document.querySelector('[data-card]').contains(${element(card)})`, 'the card at the top', 5000);
  const before = await revision();
  const end = await dragGrip(cardId, 1);
  assert.match(await rowsShown(), /span 2/, 'the slot did not follow the grip');
  assert.equal(await revision(), before, 'the drag stored a size before its end');
  await mouse('up', end);
  await until(`window.mc.dashboard.get().then((d) => d.revision === ${before + 1} && d.cards.find((c) => c.id === ${js(cardId)}).size === 'tall')`, 'one stored change', 5000);
  await until(`!${element(card)}.closest('[data-card]').dataset.held`, 'the card settled', 5000);
  const held = await dragGrip(cardId, 1);
  assert.match(await rowsShown(), /span 3/, 'the slot did not follow the grip again');
  await ev("(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)");
  await mouse('up', held);
  await until(`!${element(card)}.closest('[data-card]').dataset.held`, 'the card back', 5000);
  assert.match(await rowsShown(), /span 2/, 'Escape kept the size of the drag');
  assert.equal(await revision(), before + 1, 'a drag given up was stored');
  await ev(`(${element(`dashboard-grip-${cardId}`)}.focus(), ${element(`dashboard-grip-${cardId}`)}.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })), true)`);
  await until(`window.mc.dashboard.get().then((d) => d.cards.find((c) => c.id === ${js(cardId)}).size === 'small')`, 'the size from the arrow key', 5000);
  ok('the grip resizes a card with one stored change, Escape gives the size back, an arrow key resizes it too');

  writeFileSync(scriptFile, COUNT_3);
  const first = await askForRefresh(cardId);
  const asked = await question();
  assert.ok(asked.text.includes('count.js') && asked.text.toLowerCase().includes(NODE.toLowerCase()), `the question has no ${NODE}: ${asked.text}`);
  assert.equal(asked.script, COUNT_3);
  assert.equal(await ev(shows(7)), true, 'the value changed before the consent');
  await answer('consent-allow', 'Zezwól');
  assert.deepEqual(await first.answered, { ok: true, consent: 'allowed', firstRun: 'ok' });
  ok('the question shows the command, the program and the script; allowed');

  await until(shows(3), 'the value of the script', 10000);
  ok('the script writes its value on the card');

  writeFileSync(scriptFile, COUNT_4);
  assert.deepEqual(await refreshNow(cardId), { ok: false });
  await until(questionShown, 'the question about the changed script');
  const again = await question();
  assert.equal(again.heading, `Skrypt karty „${TITLE}” się zmienił`);
  assert.equal(again.script, COUNT_4);
  await until(`${element(card)}?.textContent.includes('Wymaga zgody')`, 'the card that needs consent', 5000);
  await answer('consent-deny', 'Odmów');
  // A denied script leaves the card, which keeps its last value.
  await until(`window.mc.dashboard.get().then((d) => d.cards.some((c) => c.id === ${js(cardId)} && !c.refresh))`, 'the refresh taken off the card', 5000);
  await sleep(1500);
  assert.equal(await ev(shows(3)), true, `the card shows ${await textOf(card)}`);
  assert.ok(!existsSync(ranChanged), 'the changed script ran without a consent');
  ok('a changed script needs a new consent; denied, it does not run and the value stays');

  // The denied refresh is gone, so its agent asks for it once more; now the new script may run.
  const second = await askForRefresh(cardId);
  await answer('consent-allow', 'Zezwól');
  assert.deepEqual(await second.answered, { ok: true, consent: 'allowed', firstRun: 'ok' });
  await until(shows(4), 'the value of the changed script', 10000);
  await press('dashboard-more');
  await press('dashboard-scripts');
  const row = element(`dashboard-script-${cardId}`);
  await until(`${row}?.textContent.includes(${js(`node ${SCRIPT}`)}) && ${row}.textContent.includes('Zgoda udzielona')`, 'the script in the dialog');
  assert.deepEqual(await refreshNow(cardId), { ok: true });
  await press('dialog-dashboard-scripts-close');
  await until(`!${element('dialog-dashboard-scripts')}`, 'the dialog closed', 5000);
  await press('dashboard-more');
  await press('dashboard-pause-all');
  await until('window.mc.loadSnapshot().then((s) => s.state.automation.paused === true)', 'the pause');
  // Held is only what starts by itself: the user's own click runs the script.
  assert.deepEqual(await refreshNow(cardId), { ok: true });
  await until(`!!${element('dashboard-paused')}`, 'the line of the pause');
  await press('dashboard-resume');
  await until('window.mc.loadSnapshot().then((s) => s.state.automation.paused === false)', 'the end of the pause');
  await until(`!${element('dashboard-paused')}`, 'the line gone');
  ok('the scripts of the cards list it, and during the pause of everything a click still refreshes the card');

  await openDashboard();
  await until(`!!${element(card)}?.querySelector('[aria-haspopup="menu"]')`, 'the menu button of the card');
  await ev(`(${element(card)}.querySelector('[aria-haspopup="menu"]').click(), true)`);
  await press('dashboard-card-remove');
  await until(`!!${element('dialog-confirm')}`, 'the confirmation');
  await press('confirm-ok');
  await until(`!${element(card)}`, 'the card removed');
  const { cards } = await dashboard({ action: 'list' });
  assert.ok(!cards.some((c) => c.id === cardId), `the agent still sees the card: ${js(cards)}`);
  ok('a card the user removes is gone for its agent');

  const { pageId } = await dashboard({ action: 'pages', op: 'create', title: 'Raport', format: 'markdown', content: PAGE });
  assert.ok(pageId, 'pages create answered no pageId');
  await press(`dashboard-tab-${pageId}`);
  const shown = element(`dashboard-page-${pageId}`);
  // A chart that cannot be drawn is a message without this picture.
  await until(`!!${shown}?.querySelector('[data-chart] svg[role="img"]')`, 'the chart of the page');
  const image = await ev(`(() => { const b = ${shown}.querySelector('[data-blocked-image]'); return b && { text: b.textContent, href: b.getAttribute('href') }; })()`);
  assert.deepEqual(image, { text: 'Obraz: logo (kliknij, aby otworzyć w przeglądarce)', href: PAGE_IMAGE });
  assert.equal(await ev(`${shown}.querySelectorAll('img').length`), 0, 'the page holds a picture');
  assert.equal(await ev(`performance.getEntriesByName(${js(PAGE_IMAGE)}).length`), 0, 'the remote picture was asked for');
  await ev(`(${shown}.querySelector(${js(`a[href="${PAGE_LINK}"]`)}).click(), true)`);
  await until(`${element('dialog-confirm')}?.textContent.includes(${js(PAGE_LINK)})`, 'the question about the link', 5000);
  await press('confirm-cancel');
  await until(`!${element('dialog-confirm')}`, 'the question about the link closed', 5000);
  ok('a Markdown page draws its chart, only names its remote picture and asks before its link opens');

  await closeMcp();
  const ended = await quitApp({ child, evaluate: page.evaluate });
  page.close();
  if (!ended) throw new Error('the app did not quit');
  child = null;
}

/** Bounded: a server that is gone must not hold the check. */
async function closeMcp() {
  const closing = client;
  client = null;
  if (closing) await Promise.race([closing.close().catch(() => undefined), sleep(3000)]);
}

const markersBefore = realProfileMarkers();
let failed = false;
try {
  await run();
  assert.deepEqual(realProfileMarkers(), markersBefore, 'the real profile changed');
  ok('nothing new in the real profile');
  console.log('verify-dashboard: OK');
} catch (error) {
  failed = true;
  console.error(`verify-dashboard: FAIL ${error?.stack ?? error}`);
} finally {
  await closeMcp();
  page?.close();
  if (child) await killAppTreeAndWait(child);
  if (keep) console.log(`kept: ${scratch}`);
  else removeScratch(scratch);
}
process.exit(failed ? 1 : 0);
