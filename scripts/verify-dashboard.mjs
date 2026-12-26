// Real-app check of the Dashboard (1.3.0, plan 11 DB-2.6) on the `check` build: a scratch data dir that has the cards of
// test/fixtures/dashboard/dashboard-v1-rich.json already, a scratch home, a fake Claude in one cell without a role (no model
// calls) and the official MCP SDK client with the token of that cell; the window stays off screen. It checks, in order, that:
//   1. the code of the Dashboard is not loaded before the page is opened;
//   2. `dashboard add` puts a card on the page, next to the saved ones;
//   3. `setRefresh` shows the command, the program behind it and the script itself, and answers when the user allows them;
//   4. the script then writes its value on the card;
//   5. a changed script does not run: the card needs a new consent, the question says what changed, and Deny keeps the value;
//   6. Settings > Zaawansowane > Skrypty kart lists the script, and its pause of every script stops an allowed one;
//   7. a card the user removes is gone for its agent too;
//   8. a Markdown page an agent makes gets a tab: its chart is drawn, its remote picture is only named and its link asks first;
//   9. nothing is new in the real profile.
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
const PAUSE_ALL = '[data-settings-row="advanced.scriptsPaused"] [role="switch"]';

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
  assert.equal(again.heading, `Skrypt karty "${TITLE}" się zmienił`);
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
  await press('titlebar-settings');
  await press('settings-section-advanced');
  await until(`!!document.querySelector('[data-settings-row="advanced.scripts"] button')`, 'the row of the scripts');
  await ev(`(document.querySelector('[data-settings-row="advanced.scripts"] button').click(), true)`);
  const row = element(`dashboard-script-${cardId}`);
  await until(`${row}?.textContent.includes(${js(`node ${SCRIPT}`)}) && ${row}.textContent.includes('Zgoda udzielona')`, 'the script in Settings > Zaawansowane > Skrypty kart');
  // Allowed and not paused it starts, so the next answer comes from the pause.
  assert.deepEqual(await refreshNow(cardId), { ok: true });
  await until(`document.querySelector(${js(PAUSE_ALL)})?.getAttribute('aria-checked') === 'false'`, 'the pause of every script');
  await ev(`(document.querySelector(${js(PAUSE_ALL)}).click(), true)`);
  await until('window.mc.loadSnapshot().then((s) => s.state.settings.dashboardScriptsPaused === true)', 'the pause in the settings');
  assert.deepEqual(await refreshNow(cardId), { ok: false });
  await sleep(500);
  assert.equal(await present('consent-dialog'), false, 'a paused script asks');
  ok('Settings > Zaawansowane > Skrypty kart lists the script, and the pause of every script stops it');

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
