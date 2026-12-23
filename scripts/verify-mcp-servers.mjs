// Real-app check of the user's MCP servers (1.3.0, plan 09 AD-3.4) on the `check` build: a scratch data dir, a scratch home and
// a fake Claude Code; the window stays off screen. It checks, in order, that:
//   1. the page adds the stdio server `fake` (test/fixtures/fake-mcp-server.mjs) with the secret FAKE_KEY, and "Testuj" shows
//      its two tools;
//   2. the import from ~/.claude.json shows the name of a variable and never its value, and leaves the file as it was;
//   3. after a restart a Claude cell gets the server in its --mcp-config file as a reference to FAKE_KEY and the value in its
//      environment only;
//   4. no file of the data dir has the value, and nothing is new in the real profile.
//
//   npm run build:check && node scripts/verify-mcp-servers.mjs        (--keep leaves the scratch folder for inspection)
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { killAppTreeAndWait, quitApp, requireBuild, ROOT } from './real-app.mjs';
import { connectPage, freePort, launchApp, readText, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const windows = process.platform === 'win32';
const keep = process.argv.includes('--keep');
const CELL = 'mcp-cell';
const SECRET = 's3cret';
const IMPORTED_SECRET = 'plain-secret';
const SERVER = join(ROOT, 'test', 'fixtures', 'fake-mcp-server.mjs');

requireBuild();

const scratch = mkdtempSync(join(tmpdir(), 'unimux-mcp-servers-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'project');
const agents = join(scratch, 'fake-agents');
const home = join(scratch, 'home');
for (const dir of [dataDir, project, agents, home]) mkdirSync(dir, { recursive: true });
const cellConfig = join(dataDir, 'mcp', `${CELL}.json`);
const secretArrived = join(agents, 'secret-arrived.txt');
const claudeJson = join(home, '.claude.json');

/** A named check: throws with its name, so the run stops at the first one that fails. */
function expect(name, ok, detail = '') {
  if (!ok) throw new Error(`${name}${detail ? `: ${detail}` : ''}`);
  console.log(`ok   ${name}`);
}

function seed() {
  // `--version` answers like Claude Code; a session notes whether FAKE_KEY arrived in its environment and stays open.
  const fake = join(agents, windows ? 'claude.cmd' : 'claude');
  writeFileSync(fake, windows
    ? `@echo off\r\nif "%~1"=="--version" goto ver\r\nif "%FAKE_KEY%"=="${SECRET}" echo yes>"%~dp0secret-arrived.txt"\r\nping -n 100000 127.0.0.1 >nul\r\nexit /b 0\r\n:ver\r\necho 2.1.354 (Claude Code)\r\n`
    : `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.354 (Claude Code)"; exit 0; fi\n[ "$FAKE_KEY" = "${SECRET}" ] && echo yes > "$(dirname "$0")/secret-arrived.txt"\nsleep 100000\n`);
  if (!windows) chmodSync(fake, 0o755);
  writeFileSync(claudeJson, js({ mcpServers: { imported: { command: 'npx', args: ['-y', 'some-mcp'], env: { X: IMPORTED_SECRET } } } }));
  writeFileSync(join(dataDir, 'state.json'), js({
    version: 1, activeProjectId: 'p',
    projects: [{ id: 'p', name: 'MCP check', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
      id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] },
      cells: [{ id: CELL, name: 'Agent', profileId: 'claude' }],
    }] }],
    profiles: [{ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }],
    snippets: [], presets: [], notes: [],
    settings: { language: 'pl', fontSize: 13, shell: windows ? 'cmd' : 'bash', lastProfileId: 'claude' },
  }));
}

/** PATH with the fake Claude first, under every spelling the environment has. */
function pathEnv() {
  const keys = new Set(['PATH', ...Object.keys(process.env).filter((k) => k.toUpperCase() === 'PATH')]);
  const path = agents + delimiter + (process.env.PATH ?? process.env.Path ?? '');
  return Object.fromEntries([...keys].map((k) => [k, path]));
}

// ── the app ──
let child = null;
let page = null;
const ev = (expression) => page.evaluate(expression);
const element = (id) => `document.querySelector(${js(tid(id))})`;
const until = (expression, label, ms = 15000) => waitFor(page, expression, ms, label);
async function press(id) {
  await until(`!!${element(id)} && !${element(id)}.disabled`, id);
  await ev(`(${element(id)}.click(), true)`);
}
async function fill(id, value) {
  await until(`!!${element(id)}`, id);
  await ev(`(() => {
    const el = ${element(id)};
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${js(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until(`${element(id)}?.value === ${js(value)}`, `${id} filled`);
}
async function start() {
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port, extraEnv: { ...pathEnv(), CLAUDE_CONFIG_DIR: null } });
  page = await connectPage(port, { timeoutMs: 60000 });
  await until('window.__mc?.useStore?.getState?.().ready === true', 'renderer ready', 60000);
}
async function stop() {
  const ended = await quitApp({ child, evaluate: page.evaluate });
  page.close();
  expect('the app quits', ended);
  child = null;
}
async function untilFile(file, label, ms = 30000) {
  for (const end = Date.now() + ms; !existsSync(file); await sleep(200)) if (Date.now() > end) throw new Error(`no ${label}`);
}

/** The files of a folder and its subfolders that hold `text`; the WebView's own profile is not ours. */
function filesWith(text, dir = dataDir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'webview2' ? [] : filesWith(text, path);
    try { return readFileSync(path).includes(text) ? [path] : []; } catch { return []; }
  });
}

async function run() {
  seed();
  const claudeJsonBefore = readText(claudeJson);
  await start();

  await press('rail-more');
  await press('rail-more-mcpServers');
  await until(`!!${element('mcp-servers-empty')}`, 'the page without servers');
  await press('mcp-server-add');
  await fill('mcp-server-name', 'fake');
  await fill('mcp-server-command', 'node');
  await fill('mcp-server-args', SERVER);
  await press('mcp-secret-add');
  await fill('mcp-secret-name', 'FAKE_KEY');
  await fill('mcp-secret-value', SECRET);
  await press('mcp-server-test');
  await until(`!!${element('mcp-server-test-result')}`, 'the result of the test', 20000);
  const result = await ev(`${element('mcp-server-test-result')}.textContent`);
  expect('"Testuj" shows the 2 tools', result.includes('Narzędzia: 2') && result.includes('echo') && result.includes('secret_is_set'), result);
  await press('mcp-server-save');
  await until(`!${element('dialog-mcp-server')}`, 'the form closed after saving');
  const [saved] = await ev('window.mc.loadState().then((s) => s.settings.mcpServers ?? [])');
  expect('the server is in the settings with the name of its secret', saved?.name === 'fake' && js(saved.secretEnv) === '["FAKE_KEY"]', js(saved));
  expect('the vault has the secret', js(await ev(`window.mc.mcpServers.secretNames(${js(saved.id)})`)) === '["FAKE_KEY"]');
  await until(`!!${element(`mcp-server-row-${saved.id}`)}`, 'the row of the server');

  await press('mcp-server-import');
  await press('mcp-import-claudeUser');
  await until(`!!${element('dialog-mcp-import')}`, 'the import');
  const preview = await ev(`${element('dialog-mcp-import')}.textContent`);
  expect('the import shows the variable X', preview.includes('imported') && preview.includes('Do uzupełnienia: X'), preview);
  const imported = await ev(`window.mc.mcpServers.importPreview('claudeUser').then(JSON.stringify)`);
  expect('the import never has the value', !preview.includes(IMPORTED_SECRET) && !imported.includes(IMPORTED_SECRET));
  await press('mcp-import-add');
  await until(`window.mc.loadState().then((s) => s.settings.mcpServers?.some((d) => d.name === 'imported' && !d.enabled))`, 'the imported server, turned off');
  expect('the import adds the server turned off', true);
  expect('the source file is unchanged', JSON.stringify(JSON.parse(readText(claudeJson)).mcpServers) === JSON.stringify(JSON.parse(claudeJsonBefore).mcpServers));
  // The state is written a moment after an edit.
  const stateFile = join(dataDir, 'state.json');
  for (const end = Date.now() + 15000; !readText(stateFile).includes('"imported"'); await sleep(200)) if (Date.now() > end) throw new Error('state.json has no imported server');
  await stop();

  rmSync(cellConfig, { force: true });
  await start();
  await untilFile(cellConfig, 'config of the Claude cell');
  const config = readText(cellConfig);
  const entry = JSON.parse(config).mcpServers.fake;
  expect('the cell has the server with a reference to FAKE_KEY', entry?.env?.FAKE_KEY === '${FAKE_KEY}' && entry.command === 'node' && js(entry.args) === js([SERVER]), js(entry));
  expect('the cell has no server that is off', !config.includes('imported'));
  await untilFile(secretArrived, 'FAKE_KEY in the environment of the cell');
  expect('the value is in the environment of the cell', true);
  expect('mcp-servers/vault.json has no plain value', !readText(join(dataDir, 'mcp-servers', 'vault.json')).includes(SECRET));
  const leaks = [...filesWith(SECRET), ...filesWith(IMPORTED_SECRET)];
  expect('no file of the data dir has a value', leaks.length === 0, leaks.join(', '));
  await stop();
}

const markersBefore = realProfileMarkers();
let failed = false;
try {
  await run();
  const markersAfter = realProfileMarkers();
  expect('nothing new in the real profile', js(markersBefore) === js(markersAfter), markersAfter.join(', '));
  console.log('verify-mcp-servers: OK');
} catch (error) {
  failed = true;
  console.error(`verify-mcp-servers: FAIL ${error?.message ?? error}`);
} finally {
  page?.close();
  if (child) await killAppTreeAndWait(child);
  if (keep) console.log(`kept: ${scratch}`);
  else removeScratch(scratch);
}
process.exit(failed ? 1 : 0);
