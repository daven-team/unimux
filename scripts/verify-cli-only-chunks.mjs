// Real-app check that a user who stays in CLI mode never loads the code of Agent mode, the Dashboard or the Usage page (1.3.0,
// spec 3.2) on the `check` build: a scratch data dir and home, one git project with a 2x2 grid of plain shells and a made-up
// Claude login whose limits come from a local server. The window stays off screen. It checks that:
//   1. after Settings, Files, Git, the Library and the card of a limit ring were opened, no script the page loaded holds a test
//      id of the chat, the threads board, the Dashboard or the Usage page;
//   2. the app made no `chat` and no `dashboard` folder in the data dir;
//   3. Agent mode loads a script with the chat (so the search of step 1 finds what it looks for).
//
//   npm run build:check && node scripts/verify-cli-only-chunks.mjs        (--keep leaves the scratch folder for inspection)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { seedTrust } from './chat-seed.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { connectPage, freePort, launchApp, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';
import { openRight } from './demo-workspace.mjs';
import { closeUsageCard, openUsageCard } from './usage-rings-lib.mjs';

const js = JSON.stringify;
const keep = process.argv.includes('--keep');
const HOUR = 3_600_000;
const CELLS = ['cli-1', 'cli-2', 'cli-3', 'cli-4'];
const CHAT = 'chat-view';
/** Test ids that only the lazy code has. */
const LAZY_IDS = [CHAT, 'chat-composer', 'threads-board', 'dashboard-view', 'usage-page', 'usage-chart'];

requireBuild();

const scratch = mkdtempSync(join(tmpdir(), 'unimux-cli-only-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'project');
const home = join(scratch, 'home');

function seed() {
  for (const dir of [dataDir, project, join(home, '.claude')]) mkdirSync(dir, { recursive: true });
  // The Git tile needs a repository.
  execFileSync('git', ['init', '-q', '-b', 'main', project], { windowsHide: true, stdio: 'ignore' });
  writeFileSync(join(project, 'readme.md'), '# CLI only\n');
  // Agent mode (step 3) asks for a folder nobody has agreed to.
  seedTrust(dataDir, project);
  // A limit ring needs a login.
  writeFileSync(join(home, '.claude', '.credentials.json'), js({ claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: Date.now() + 8 * HOUR, scopes: ['user:inference'], subscriptionType: 'max' } }));
  writeFileSync(join(home, '.claude.json'), js({ oauthAccount: { emailAddress: 'cli-only@example.com', accountUuid: 'fake-uuid-cli-only', organizationUuid: 'fake-org' }, projects: {} }));
  const areas = CELLS.map((_, i) => ({ col: i % 2, row: Math.floor(i / 2), colSpan: 1, rowSpan: 1 }));
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: 'p',
    projects: [{ id: 'p', name: 'CLI only', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
      id: 't', name: 'Grid', layout: { cols: 2, rows: 2, areas }, cells: CELLS.map((id) => ({ id, name: id, profileId: 'shell' })),
    }] }],
    profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
    // The Library starts closed: without these flags it is open and the click of step 1 would close it.
    snippetsOpen: false, notesOpen: false, libraryOpen: false,
    snippets: [], presets: [], notes: [],
    settings: { language: 'en', fontSize: 13, shell: process.platform === 'win32' ? 'cmd' : 'zsh', lastProfileId: 'shell', backgroundLoad: 'off', showAiUsage: true, appMode: 'cli', agentModeNoticeSeen: true },
  }));
}

/** The limits of the login. */
async function limitsServer() {
  const server = createServer((req, res) => {
    if (req.url !== '/usage') { res.writeHead(404); res.end(); return; }
    const at = (ms) => new Date(Date.now() + ms).toISOString();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(js({ five_hour: { utilization: 30, resets_at: at(2 * HOUR) }, seven_day: { utilization: 40, resets_at: at(72 * HOUR) } }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

/**
 * Every script the page loaded, as `{ name, ids }` with the ids of LAZY_IDS in its text. The build writes strings in any of the
 * three quotes.
 */
const LOADED_SCRIPTS = `(async () => {
  const loaded = [...performance.getEntriesByType('resource').map((entry) => entry.name), ...[...document.scripts].map((script) => script.src)];
  const urls = [...new Set(loaded)].filter((url) => /\\.js(\\?|$)/.test(url));
  return Promise.all(urls.map(async (url) => {
    const answer = await fetch(url);
    if (!answer.ok) throw new Error('cannot read ' + url + ': ' + answer.status);
    const text = await answer.text();
    return { name: url.split('/').pop(), ids: ${js(LAZY_IDS)}.filter((id) => new RegExp('["\\'\`]' + id + '["\\'\`]').test(text)) };
  }));
})()`;

let server = null;
let child = null;
let page = null;
const see = (selector, label, ms = 30000) => waitFor(page, `!!document.querySelector(${js(selector)})`, ms, label);
async function open(button, shown, label) {
  await see(tid(button), `the button of ${label}`);
  await page.evaluate(`(document.querySelector(${js(tid(button))}).click(), true)`);
  await see(tid(shown), label);
}

async function start() {
  const port = await freePort();
  const base = `http://127.0.0.1:${server.address().port}`;
  child = launchApp({ dataDir, scratch, port, extraEnv: { CLAUDE_CONFIG_DIR: null, MC_USAGE_CLAUDE_URL: `${base}/usage`, MC_USAGE_CLAUDE_TOKEN_URL: `${base}/token`, MC_USAGE_CODEX_URL: `${base}/codex` } });
  page = await connectPage(port, { timeoutMs: 60000 });
  await page.send('Page.enable');
  // The page keeps the first 250 loads only, and every call to the host is one of them: more room before the first script.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'performance.setResourceTimingBufferSize(100000); window.__allLoadsKept = true;' });
  // A reload before the first page is there loads about:blank.
  await waitFor(page, `document.readyState === 'complete' && !!window.mc`, 60000, 'the first page of the app');
  await page.send('Page.reload');
  await waitFor(page, 'window.__allLoadsKept === true && window.__mc?.useStore?.getState?.().ready === true', 60000, 'the page after the reload');
  await waitFor(page, `${js(CELLS)}.every((id) => !!window.__mc.terminals.xterm(id))`, 60000, 'the four terminals');
}

async function run() {
  seed();
  server = await limitsServer();
  await start();

  await open('titlebar-settings', 'settings-page', 'Settings');
  await sleep(1000); // its first section
  await page.evaluate('(window.__mc.useStore.getState().setUi({ settingsTabOpen: false, settingsActive: false }), true)');
  await open('rail-tile-files', 'files-view', 'Files');
  await open('rail-tile-git', 'git-panel', 'Git');
  await openRight(page, 'library');
  await openUsageCard(page, 'claude');
  await closeUsageCard(page);
  await sleep(3000); // what loads or saves a moment later

  const scripts = await page.evaluate(LOADED_SCRIPTS);
  if (!scripts.some(({ name }) => /^index-/.test(name)) || !scripts.some(({ name }) => /^GitPanel-/.test(name))) throw new Error(`the list of loaded scripts is not whole: ${scripts.map((s) => s.name).join(', ')}`);
  const lazy = scripts.filter(({ ids }) => ids.length);
  if (lazy.length) throw new Error(`CLI mode loaded ${lazy.map(({ name, ids }) => `${name} (${ids.join(', ')})`).join('; ')}`);
  const folders = ['chat', 'dashboard'].filter((name) => existsSync(join(dataDir, name)));
  if (folders.length) throw new Error(`CLI mode made the folder ${folders.join(' and ')} in the data dir`);
  console.log(`CLI-only session loaded no Agent, Dashboard or Usage code (${scripts.length} scripts)`);

  await open('mode-switch-agent', 'agent-main', 'the Agent workspace');
  const chat = (await page.evaluate(LOADED_SCRIPTS)).find(({ ids }) => ids.includes(CHAT));
  if (!chat) throw new Error('Agent mode loaded no script with the chat: the check looks for the wrong thing');
  console.log(`positive control: Agent mode loaded the chat (${chat.name})`);
  if (!(await quitApp({ child, evaluate: page.evaluate }))) throw new Error('the app did not quit by itself');
}

let failed = false;
try {
  await run();
  console.log('verify-cli-only-chunks: OK');
} catch (error) {
  failed = true;
  console.error(`verify-cli-only-chunks: FAIL ${error?.message ?? error}`);
} finally {
  page?.close();
  await killAppTreeAndWait(child);
  server?.close();
  if (keep) console.log(`kept: ${scratch}`);
  else removeScratch(scratch);
}
process.exit(failed ? 1 : 0);
