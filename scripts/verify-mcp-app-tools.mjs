// Real-app check of the 1.2.8 unimux tools for agents: the built app (npm run build:check) with isolated data, a scratch home
// and a fake Claude (no model calls), driven over CDP, and the official MCP SDK client connecting with the token of a Claude
// cell WITHOUT a role (the per-cell --mcp-config file), the way Codex does (no elicitation: every question is the app's own
// dialog).
// Checks: the no-role cell gets the app tools of its 1.3.0 catalog variant, claude/member (a group the variant defers is
// behind unimux_more; no team tools, no notes and snippets: library does their work); projects create -> listed; ssh
// generateKey -> a public key only; ssh addHost -> listed without secrets, a password field refused; databases createSqlite
// + add -> test ok; notes (unlisted, still callable) create + append; notes remove -> the dialog appears in the main window,
// Deny over CDP -> {denied: true}, the note stays;
// a state of 1.2.8 with the tools and their questions off -> after a restart the no-role cell has the same tools and a removal
// still asks.
// Usage: npm run build:check && node scripts/verify-mcp-app-tools.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { removeScratch, scratchHome, scrubAppEnv } from './app-env.mjs';
import { isMainPage, quitApp, spawnApp } from './real-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const CELL = `${tidStart('cell-')}[data-cell-id]`;

const root = mkdtempSync(join(tmpdir(), 'unimux-mcp-app-tools-'));
const data = join(root, 'data'), agents = join(root, 'fake-agents'), project = join(root, 'project'), other = join(root, 'other');
for (const dir of [data, agents, project]) mkdirSync(dir);
const win = process.platform === 'win32';
// A fake Claude Code 2.1.310: `--version` answers like the real one, anything else just stays at the prompt.
writeFileSync(join(agents, win ? 'claude.cmd' : 'claude'), win
  ? '@echo off\r\nif "%~1"=="--version" goto ver\r\necho unimux-fake-claude-ready\r\nping -n 100000 127.0.0.1 >nul\r\nexit /b 0\r\n:ver\r\necho 2.1.310 (Claude Code)\r\n'
  : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.310 (Claude Code)"; exit 0; fi\necho unimux-fake-claude-ready\nsleep 100000\n');
if (!win) chmodSync(join(agents, 'claude'), 0o755);
const LEAD = 'tools-lead', PLAIN = 'tools-plain';
writeFileSync(join(data, 'state.json'), JSON.stringify({
  version: 1, activeProjectId: 'p', projects: [{ id: 'p', name: 'Tools audit', path: project, color: '#3b82f6', archive: [], activeTabId: 'g', tabs: [{
    id: 'g', name: 'Work', layout: { cols: 2, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }, { col: 1, row: 0, colSpan: 1, rowSpan: 1 }] },
    cells: [{ id: LEAD, name: 'Lead', profileId: 'claude', role: 'coordinator' }, { id: PLAIN, name: 'Plain', profileId: 'claude' }],
  }] }],
  profiles: [{ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' }, { id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#7a7a7a' }],
  snippets: [], presets: [], notes: [], settings: { language: 'en', agentModeIntroDismissed: true, fontSize: 13, notifications: false, shell: win ? 'cmd' : 'bash', lastProfileId: 'claude' },
  sidebarCollapsed: false, snippetsOpen: false, sidebarWidth: 228, snippetsWidth: 210,
}));
const home = scratchHome(root);
const freePort = () => new Promise((resolvePort, reject) => {
  const probe = createServer(); probe.on('error', reject);
  probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolvePort(p)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (line) => console.log(`ok   ${line}`);
const GROUPS = ['projects', 'grids', 'ssh', 'databases', 'git', 'files', 'library', 'usage', 'threads', 'agents', 'skills', 'mcpServers', 'dashboard', 'routines', 'workflows', 'waits'];
/** The 1.2.8 tools no 1.3.0 variant lists; they stay callable by name. */
const UNLISTED = ['notes', 'snippets'];
/** What a cell does with agents that it leads: unimux_more tells of these tools, and refuses them while the cell leads nobody. */
const TEAM = ['create_task', 'get_tasks', 'list_agents', 'read_inbox', 'send_message', 'update_agent', 'update_task', 'wait_for'];

/** One run of the app: launch, CDP, helpers; `close` ends it. */
async function launch() {
  const port = await freePort();
  const env = { ...scrubAppEnv({ ...process.env }), MC_DATA_DIR: data, MC_OFFSCREEN: '1', MC_DEBUG_PORT: String(port), PATH: agents + delimiter + (process.env.PATH ?? process.env.Path ?? ''), ...home.env };
  const child = spawnApp({ cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  const app = { child, output: '', exited: false, clients: [] };
  child.stdout.on('data', (d) => { app.output += d; });
  child.stderr.on('data', (d) => { app.output += d; });
  child.once('exit', () => { app.exited = true; });
  app.until = async (fn, label, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = await fn(); if (v) return v; if (app.exited) throw new Error(`App exited during ${label}: ${app.output.slice(-3000)}`); await sleep(150); }
    throw new Error(`Timeout waiting for ${label}: ${app.output.slice(-3000)}`);
  };
  const target = await app.until(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(isMainPage); } catch { return null; } }, 'debugger');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { socket.addEventListener('open', r, { once: true }); socket.addEventListener('error', j, { once: true }); });
  let id = 0; const pending = new Map();
  socket.addEventListener('message', (e) => { const m = JSON.parse(e.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } });
  app.cdp = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); socket.send(JSON.stringify({ id: n, method, params })); });
  app.evaluate = async (expression) => {
    const r = await app.cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  app.close = async () => {
    const bounded = (promise) => Promise.race([promise.catch(() => undefined), sleep(3000)]);
    await bounded(Promise.all(app.clients.map((c) => c.close())));
    await bounded(quitApp({ child, evaluate: app.evaluate, cdp: app.cdp, ms: 5000 }));
    socket.close();
    for (let i = 0; i < 50 && !app.exited; i++) await sleep(100);
    if (!app.exited) { if (win) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); else child.kill('SIGTERM'); }
    for (let i = 0; i < 50 && !app.exited; i++) await sleep(100);
  };
  await app.until(() => app.evaluate(`Boolean(window.mc && document.querySelector(${js(CELL)}))`), 'renderer boot');
  return app;
}
const configFile = (cellId) => join(data, 'mcp', `${cellId}.json`);
const tokenOf = (cellId) => /^Bearer ([0-9a-f]{64})$/.exec(JSON.parse(readFileSync(configFile(cellId), 'utf8')).mcpServers.unimux.headers.Authorization)?.[1];
async function connect(app, url, token) {
  const client = new Client({ name: 'verify-mcp-app-tools', version: '1' }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  app.clients.push(client);
  return client;
}
const snapshot = (app) => app.evaluate('window.mc.loadSnapshot().then((s) => s.state)');

let app;
try {
  app = await launch();
  const info = await app.until(async () => { const i = await app.evaluate('window.mc.getMcpInfo()'); return i.running && i; }, 'MCP server');
  await app.until(() => existsSync(configFile(PLAIN)) && existsSync(configFile(LEAD)), 'per-cell MCP configs');
  const plain = await connect(app, info.url, tokenOf(PLAIN));
  /** A tool call: its JSON answer, or throws with the tool's error text. */
  const call = async (name, args) => {
    const r = await plain.callTool({ name, arguments: args }, undefined, { timeout: 180000 });
    if (r.isError) throw new Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const tools = (await plain.listTools()).tools.map((t) => t.name);
  // A group the variant does not list must be the one unimux_more finds; with none deferred the tool is not there.
  const deferred = GROUPS.filter((g) => !tools.includes(g));
  assert.equal(tools.includes('unimux_more'), deferred.length > 0, `not listed: ${deferred}; tools: ${tools}`);
  if (deferred.length) {
    const found = (await call('unimux_more', { action: 'search' })).tools.map((t) => t.name);
    assert.deepEqual(found.sort(), [...deferred, ...TEAM].sort());
    for (const name of TEAM) await assert.rejects(call('unimux_more', { action: 'call', name, arguments: {} }), /no agents to work with yet/, `${name} without a team`);
  }
  for (const name of UNLISTED) assert.ok(!tools.includes(name), `${name} in ${tools}`);
  for (const team of TEAM) assert.ok(!tools.includes(team), team);
  assert.ok(tools.includes('create_grid'));
  ok(`a Claude cell without a role got an MCP config: ${tools.length} tools, the app groups (${deferred.length} behind unimux_more), no team tools, no ${UNLISTED.join(' or ')}`);

  // projects
  const made = await call('projects', { action: 'create', name: 'Second', path: other, createFolder: true });
  assert.ok(made.projectId);
  assert.ok(existsSync(other), 'createFolder made the folder');
  const listed = await call('projects', { action: 'list' });
  assert.ok(JSON.stringify(listed).includes(made.projectId));
  assert.ok((await snapshot(app)).projects.some((p) => p.id === made.projectId && p.name === 'Second'));
  ok(`projects create made "Second" (${made.projectId}) and its folder; projects list and the state have it`);

  // ssh keys and hosts
  const { key } = await call('ssh', { action: 'generateKey', name: 'deploy' });
  assert.match(key.publicKey, /^ssh-ed25519 /);
  assert.ok(!/PRIVATE KEY/.test(JSON.stringify(key)), 'no private key in the answer');
  const host = await call('ssh', { action: 'addHost', label: 'web', address: '10.0.0.5', username: 'root', keyId: key.keyId });
  const hosts = await call('ssh', { action: 'hosts' });
  const shown = JSON.stringify(hosts);
  assert.ok(shown.includes(host.hostId) && shown.includes('hasPassword'));
  await assert.rejects(call('ssh', { action: 'addHost', label: 'x', address: 'h', username: 'u', password: 'hunter2' }), /Secrets cannot be passed through MCP/);
  assert.ok(!JSON.stringify(await snapshot(app)).includes('hunter2'));
  ok(`ssh generateKey answered a public key only (${key.publicKey.slice(0, 24)}...); addHost "web" listed with hasPassword only; a password field refused, nothing stored`);

  // databases
  const db = join(project, 'app.db');
  await call('databases', { action: 'createSqlite', path: db });
  const conn = await call('databases', { action: 'add', kind: 'sqlite', name: 'local', path: db });
  const tested = await call('databases', { action: 'test', connectionId: conn.connectionId });
  assert.equal(tested.ok, true, JSON.stringify(tested));
  ok(`databases createSqlite + add "local" (${conn.connectionId}); test answered ok`);

  // notes (not listed since 1.3.0, still run by name), then a denied removal through the app's own dialog
  const note = await call('notes', { action: 'create', name: 'Deploy steps', text: '1. build', projectId: 'current' });
  await call('notes', { action: 'append', noteId: note.noteId, text: '2. ship' });
  const stored = (await snapshot(app)).notes.find((n) => n.id === note.noteId);
  assert.equal(stored.text, '1. build\n2. ship');
  assert.equal(stored.projectId, 'p');
  const removal = call('notes', { action: 'remove', noteId: note.noteId });
  const asked = await app.until(() => app.evaluate(`document.querySelector(${js(tid('dialog-mcp-app'))})?.textContent ?? ""`), 'the confirmation dialog');
  assert.match(asked, /Plain/);
  assert.doesNotMatch(asked, /minute/, 'a question says nothing of its time');
  await app.evaluate(`[...document.querySelectorAll(${js(`${tid('dialog-mcp-app')} button`)})].find((b) => b.textContent.trim() === "Deny").click()`);
  assert.deepEqual(await removal, { denied: true });
  assert.ok((await snapshot(app)).notes.some((n) => n.id === note.noteId), 'the note stays');
  ok(`notes create + append; notes remove asked in the window ("${asked.trim().slice(0, 70)}..."), Deny -> {denied: true}, the note stays`);

  // A user of 1.2.8 who had the tools off has them now, and is asked although the questions are stored off too.
  await app.close();
  const state = JSON.parse(readFileSync(join(data, 'state.json'), 'utf8'));
  Object.assign(state.settings, { agentTools: false, agentToolsConfirm: false });
  writeFileSync(join(data, 'state.json'), JSON.stringify(state));
  rmSync(configFile(PLAIN), { force: true });
  app = await launch();
  const info2 = await app.until(async () => { const i = await app.evaluate('window.mc.getMcpInfo()'); return i.running && i; }, 'MCP server after restart');
  await app.until(() => existsSync(configFile(PLAIN)), 'the MCP config of the no-role cell');
  const again = await connect(app, info2.url, tokenOf(PLAIN));
  assert.deepEqual((await again.listTools()).tools.map((t) => t.name), tools);
  const removal2 = again.callTool({ name: 'notes', arguments: { action: 'remove', noteId: note.noteId } }, undefined, { timeout: 180000 });
  await app.until(() => app.evaluate(`!!document.querySelector(${js(tid('dialog-mcp-app'))})`), 'the confirmation dialog after the restart');
  await app.evaluate(`[...document.querySelectorAll(${js(`${tid('dialog-mcp-app')} button`)})].find((b) => b.textContent.trim() === "Deny").click()`);
  assert.deepEqual(JSON.parse((await removal2).content[0].text), { denied: true });
  assert.ok((await snapshot(app)).notes.some((n) => n.id === note.noteId), 'the note stays');
  ok('agentTools off in the state: the no-role cell has the same tools, and a removal still asks');
  console.log('MCP app tools real-app check passed.');
} catch (error) {
  process.exitCode = 1;
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
  removeScratch(root);
}
