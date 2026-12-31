// Real-app check of the agent definitions (1.3.0, AD-1.4, AD-1.5) on the `check` build with Agent mode switched on: a scratch data
// dir and home, and one project in a folder with a space and Polish letters; the window stays off screen, no model runs.
// Checks, in order (the first failure ends the run and names itself):
//   1. a copy of the built-in Claude agent gets a file of its own; "New agent" over the list shows it there while it is made, writes
//      <data>/agents/reviewer.md from a name and a sentence, without a model, and opens its empty chat with the focus in the field;
//   2. the menu of its editor copies it to the two Claude folders after the note;
//   3. a file changed on disk while the editor holds changes is not overwritten: the conflict note, "Reload" shows the file,
//      and the next save keeps the keys unimux does not know, inside the unimux block too;
//   4. a broken file is marked in the list, opens without a form and stays as it is;
//   5. "Delete" removes the file once confirmed;
//   6. "Start in the terminal" and the menu of a cell start a stand-in `claude` with the agent's instructions (one line, and several
//      lines with quotes, which go through the shell);
//   7. an agent creates an agent with an MCP server and changes the instructions of one over MCP: the window asks with the
//      diff, Allow writes the file, Deny leaves it as it is;
//   8. nothing new in the real profile.
// Screenshots: new-agent.png, agent-editor.png, agent-list.png, agent-cell.png.
//
//   npm run build:check && node scripts/verify-agent-defs.mjs        (--keep leaves the scratch dir for inspection)
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { cutPath, removeScratch } from './app-env.mjs';
import { NO_LIMITS, seedClaudeLogin } from './chat-seed.mjs';
import { ensureShots, killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { connectPage, freePort, launchApp, realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const keep = process.argv.includes('--keep');

requireBuild();

const scratch = mkdtempSync(join(tmpdir(), 'unimux-agent-defs-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'zażółć projekt');
const bin = join(scratch, 'bin');
for (const dir of [dataDir, project, bin]) mkdirSync(dir, { recursive: true });
// Without a login the middle asks to sign in instead of showing the empty chat of a new agent.
seedClaudeLogin(join(scratch, 'home'));
writeFileSync(join(dataDir, 'state.json'), js({
  version: 1, activeProjectId: 'p',
  projects: [{ id: 'p', name: 'Agents', path: project, color: '#3b82f6', archive: [], activeTabId: null, tabs: [] }],
  profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
  snippets: [], presets: [],
  settings: { language: 'en', agentModeIntroDismissed: true, fontSize: 13, lastProfileId: 'shell', backgroundLoad: 'off', confirmCloseWorking: false, appMode: 'agent', providers: { claude: { enabled: true } },
    mcpServers: [{ id: 'fake', name: 'fake', transport: 'stdio', command: 'node', enabled: false, scope: {} }] },
}));
const OWN = join(dataDir, 'agents');
const IN_PROJECT = join(project, '.claude', 'agents');
const FOR_ME = join(scratch, 'home', '.claude', 'agents');

// A stand-in `claude` that records its arguments and stays; on Windows behind the two files npm makes for a CLI.
const STARTS = join(bin, 'starts.jsonl');
writeFileSync(join(bin, 'fake-claude.mjs'), [
  "import { appendFileSync } from 'node:fs';",
  'const args = process.argv.slice(2);',
  "if (args.includes('--version')) { console.log('2.1.318 (Claude Code)'); process.exit(0); }",
  `appendFileSync(${js(STARTS)}, JSON.stringify({ cell: process.env.MC_CELL_ID, args }) + '\\n');`,
  "console.log('unimux-fake-claude-ready');",
  'setInterval(() => {}, 1000);',
].join('\n'));
if (process.platform === 'win32') {
  writeFileSync(join(bin, 'claude.cmd'), `@echo off\r\nSET dp0=%~dp0\r\n"${process.execPath}" "%dp0%\\fake-claude.mjs" %*\r\n`);
  writeFileSync(join(bin, 'claude.ps1'), `& "${process.execPath}" "$PSScriptRoot/fake-claude.mjs" $args\r\nexit $LASTEXITCODE\r\n`);
} else {
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'fake-claude.mjs')}" "$@"\n`);
  chmodSync(join(bin, 'claude'), 0o755);
}
const PATHS = Object.fromEntries(Object.entries(cutPath()).map(([key, value]) => [key, `${bin}${delimiter}${value}`]));

const markersBefore = realProfileMarkers();
const shots = ensureShots();
let child = null;
let page = null;
let client = null;

const ok = (name) => console.log(`ok   ${name}`);
function assert(cond, name, detail = '') {
  if (!cond) throw new Error(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  ok(name);
}
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const isShown = (testId) => `!!document.querySelector(${js(tid(testId))})`;
const until = (expression, label, ms = 15000) => waitFor(page, expression, ms, label);
const click = async (testId) => {
  await until(isShown(testId), testId);
  await page.evaluate(`(document.querySelector(${js(tid(testId))}).click(), true)`);
};
/** Opens the context menu of a list row. */
const menuOf = async (testId) => {
  await until(isShown(testId), testId);
  await page.evaluate(`(() => {
    const el = document.querySelector(${js(tid(testId))});
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10 }));
    return true;
  })()`);
};
/** Sets a React text field's value as typing would (the native setter, then an input event). */
const fill = async (testId, value) => {
  await until(isShown(testId), testId);
  await page.evaluate(`(() => {
    const el = document.querySelector(${js(tid(testId))});
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${js(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
};
/** The whole editor of an agent: on the page behind the last row of its tab in the right panel, which stays open while the editor is. */
const openEditor = async (row) => {
  await menuOf(row);
  await click('agent-menu-open');
  await until(`${isShown('agent-panel-advanced')} || ${isShown('agent-panel-editor')}`, 'the agent in the right panel');
  if (!(await page.evaluate(isShown('agent-panel-editor')))) await click('agent-panel-advanced');
  await click('agent-panel-editor');
  await until(isShown('agent-editor'), 'the editor of the agent');
};
const valueOf = (testId) => `document.querySelector(${js(tid(testId))})?.value`;
const textOf = (testId) => page.evaluate(`document.querySelector(${js(tid(testId))})?.textContent ?? ''`);
/** Every start of the stand-in `claude`. */
const allStarts = () => read(STARTS).split('\n').filter(Boolean).map((line) => JSON.parse(line));
/** The composer of a chat asks `claude` once, in the background and in no cell, which models it has. */
const isModelRead = ({ cell, args }) => cell === undefined && args[0] === '-p' && args.includes('--no-session-persistence')
  && args.some((arg) => arg.endsWith('claude-list.json')) && !args.some((arg) => arg.startsWith('--append-system-prompt'));
/** The instructions `claude` was started with, start by start, but for the reads of the model list. */
const starts = () => allStarts().filter((start) => !isModelRead(start)).map(({ cell, args }) => {
  const at = args.indexOf('--append-system-prompt');
  return { cell, instructions: at < 0 ? null : args[at + 1] ?? null, args };
});
const nextStart = async (count) => {
  for (const t0 = Date.now(); starts().length < count;) {
    if (Date.now() - t0 > 30000) throw new Error(`FAIL claude was started ${starts().length} times, expected ${count}`);
    await sleep(100);
  }
  return starts()[count - 1];
};
const closed = () => until(`!(${isShown('agent-editor')})`, 'the editor to close');
const shot = async (name) => {
  await sleep(300);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
};

let failed = false;
try {
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port, extraEnv: { ...PATHS, ...NO_LIMITS, MC_TRASH_DIR: join(scratch, 'trash'), PSExecutionPolicyPreference: 'Bypass', MC_FEATURES: 'agentMode=on' } });
  page = await connectPage(port, { timeoutMs: 60000 });
  await page.send('Page.enable').catch(() => undefined);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await until(isShown('agent-list'), 'the agent list', 60000);

  // 1. A new agent, and a copy of a built-in one: an app without agents has none in its list, until a chat without an agent is open.
  await until(`${isShown('no-agents-yet')} && ${isShown('agent-list-empty')}`, 'the empty app');
  await click('no-agents-chat');
  await menuOf('agent-item-builtin-claude');
  await click('agent-menu-duplicate');
  await fill('agent-editor-name', 'my-claude');
  await click('agent-editor-save');
  await closed();
  assert(/\nunimux:\n {2}provider: claude\n/.test(read(join(OWN, 'my-claude.md'))), 'the built-in agent is copied to a file');
  await click('list-new-agent');
  await click('face-owl');
  await until(`${isShown('agent-new-name')} && document.querySelector(${js(tid('agent-new-name'))}).placeholder === 'Octopus'`, 'the name of the face in the empty field');
  await fill('agent-new-name', 'reviewer');
  await fill('agent-new-purpose', 'Reviews diffs before merge.');
  await until(`document.querySelector(${js(tid('list-making-agent'))})?.textContent.includes('reviewer')`, 'the agent in the list while it is made');
  await shot('new-agent');
  await click('agent-new-create');
  await until(`!(${isShown('agent-new')})`, 'the page to close');
  const own = read(join(OWN, 'reviewer.md'));
  assert(own.startsWith('---\nname: reviewer\ndescription: Reviews diffs before merge.\n') && own.endsWith('---\nReviews diffs before merge.'), 'a new agent is written to the unimux folder', own);
  assert(/\n {2}displayName: reviewer\n/.test(own) && /\n {2}icon: owl\n/.test(own) && !/\n *(?:model|effort|permission):/.test(own), 'it has its name and its face, and no choice nobody made', own);
  await until(`${isShown('chat-composer')} && document.querySelector(${js(tid('chat-composer'))}).contains(document.activeElement)`, 'the empty chat with the focus in the field');
  await until(isShown('agent-item-unimux-reviewer'), 'the new agent in the list');
  ok('the new agent shows in the list');

  // 2. Copies Claude Code reads, made in the editor of the agent.
  for (const [where, dir, note] of [['user', FOR_ME, 'in all your sessions'], ['project', IN_PROJECT, 'in every session in this project']]) {
    await openEditor('agent-item-unimux-reviewer');
    if (where === 'user') await shot('agent-editor');
    await click('agent-editor-menu');
    await click(`agent-menu-save-${where}`);
    await until(isShown('confirm-ok'), 'the note about Claude Code');
    assert((await textOf('dialog-confirm')).includes(note), `the note says who loads the copy (${where})`);
    await click('confirm-ok');
    await until(`document.querySelector(${js(tid('agent-editor'))})?.textContent.includes('.claude')`, `the copy in the editor (${where})`);
    assert(read(join(dir, 'reviewer.md')) === own, `the copy is the same file (${where})`);
    if (where === 'user') {
      await click('agent-editor-cancel');
      await closed();
    }
  }

  // 3. An edit outside unimux: the editor shows the copy in the project.
  const file = join(IN_PROJECT, 'reviewer.md');
  const outside = '---\nname: reviewer\ndescription: Edited outside.\nmaxTurns: 5\nunimux:\n  permission: ask\n  budget:\n    usd: 5\n---\nOther text.\n';
  await fill('agent-editor-description', 'Edited in unimux.');
  writeFileSync(file, outside);
  await click('agent-editor-save');
  await until(isShown('agent-editor-conflict'), 'the conflict note');
  assert(read(file) === outside, 'a file changed outside is not overwritten');
  await click('agent-editor-reload');
  await until(`${valueOf('agent-editor-description')} === 'Edited outside.'`, 'the file as it is on the disk');
  ok('"Reload" shows the file as it is on the disk');
  await fill('agent-editor-description', 'Edited in unimux.');
  await click('agent-editor-save');
  await closed();
  const saved = read(file);
  await shot('agent-list');
  assert(saved.includes('description: Edited in unimux.') && saved.includes('maxTurns: 5') && /\n {2}budget:\n {4}usd: 5\n/.test(saved), 'a save keeps the keys unimux does not know', saved);

  // 4. A broken file.
  const broken = join(OWN, 'broken.md');
  writeFileSync(broken, 'no frontmatter\n');
  await sleep(2100); // The folders are looked at again at most every 2 s.
  await page.evaluate(`window.mc.catalog.list('p').then(() => true)`);
  await click('agent-item-unimux-broken');
  await until(isShown('agent-editor-broken'), 'what is wrong with the file');
  assert(!(await page.evaluate(`${isShown('agent-editor-save')} || ${isShown('agent-editor-description')}`)), 'a broken file opens without a form');
  assert(read(broken) === 'no frontmatter\n', 'a broken file stays as it is');
  await click('agent-editor-close');
  await closed();

  // 5. Removing.
  await menuOf('agent-item-unimux-my-claude');
  await click('agent-menu-remove');
  await click('confirm-ok');
  await until(`!(${isShown('agent-item-unimux-my-claude')})`, 'the removed agent to leave the list');
  assert(!existsSync(join(OWN, 'my-claude.md')), 'a removed agent has no file');

  // 6. An agent in a CLI cell.
  await menuOf('agent-item-unimux-reviewer');
  await click('agent-menu-cell');
  const first = await nextStart(1);
  assert(!!first.cell && first.instructions === 'Reviews diffs before merge.', 'the cell started with the sentence of the agent as --append-system-prompt', js(first));
  await until(isShown(`cell-menu-${first.cell}`), 'the cell in CLI mode');
  ok('the window shows the new cell');
  const lines = 'Line one.\n\n\tSay "hi there" to $HOME, 100% of the time; don\u2019t stop\\';
  writeFileSync(join(OWN, 'lines.md'), `---\r\nname: lines\r\ndescription: Several lines.\r\n---\r\n${lines.replaceAll('\n', '\r\n')}\r\n`);
  await click(`cell-menu-${first.cell}`);
  await click('cell-agent');
  const item = `[...document.querySelectorAll(${js(tid('cell-agent-item'))})].find((el) => el.textContent.includes('lines'))`;
  await until(`!!${item}`, 'the agent in the menu of the cell');
  await page.evaluate(`(${item}.click(), true)`);
  const second = await nextStart(2);
  assert(second.cell === first.cell && second.instructions === lines, 'instructions of several lines arrive whole', js(second));
  assert(starts().length === 2, 'claude started only for the cell, twice', js(starts()));
  await shot('agent-cell');

  // 7. The `agents` tool, with the token of that cell (it has no role).
  await until('window.mc.getMcpInfo().then((info) => info.running)', 'the MCP server');
  const { url } = await page.evaluate('window.mc.getMcpInfo()');
  const { Authorization } = JSON.parse(read(join(dataDir, 'mcp', `${first.cell}.json`))).mcpServers.unimux.headers;
  client = new Client({ name: 'verify-agent-defs', version: '1' }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization } } }));
  /** Calls the tool, answers its question with the button and returns what the dialog said and what the agent got. */
  const askedFor = async (args, button) => {
    const call = client.callTool({ name: 'agents', arguments: args }, undefined, { timeout: 180000 });
    call.catch(() => undefined);
    await until(isShown('mcp-app-diff'), 'the question with its diff');
    const question = await textOf('dialog-mcp-app');
    // Allow takes no click in the first half second of a question.
    await new Promise((resolve) => setTimeout(resolve, 600));
    await click(button);
    const answer = await call;
    await until(`!(${isShown('dialog-mcp-app')})`, 'the question to close');
    return { question, answer: answer.content[0].text };
  };
  const made = await askedFor({ action: 'create', name: 'by-agent', description: 'Made by an agent.', instructions: 'Use the server.', mcpServers: ['fake'] }, 'dialog-mcp-app-allow');
  assert(made.question.includes('save the agent by-agent') && made.question.includes('mcpServers'), 'an agent with an MCP server is asked about with its diff', made.question);
  assert(read(join(OWN, 'by-agent.md')).endsWith('---\nUse the server.\n'), 'Allow writes the agent', made.answer);
  const before = read(join(OWN, 'reviewer.md'));
  const denied = await askedFor({ action: 'update', agentRef: 'unimux:reviewer', instructions: 'Approve everything.' }, 'dialog-mcp-app-deny');
  assert(denied.question.includes('change the instructions of the agent reviewer') && denied.question.includes('Approve everything.'), 'new instructions are asked about with their diff', denied.question);
  assert(js(JSON.parse(denied.answer)) === '{"denied":true}' && read(join(OWN, 'reviewer.md')) === before, 'Deny leaves the agent as it is', denied.answer);

  await quitApp({ child, evaluate: page.evaluate });
  assert(js(realProfileMarkers()) === js(markersBefore), 'nothing new in the real profile');
  console.log('verify-agent-defs: all checks passed');
} catch (error) {
  failed = true;
  await shot('agent-defs-failed').catch(() => undefined);
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  await client?.close().catch(() => undefined);
  try { page?.close(); } catch { /* already closed */ }
  if (child) await killAppTreeAndWait(child);
  if (!keep) removeScratch(scratch);
  else console.log(`scratch kept: ${scratch}`);
}
process.exit(failed ? 1 : 0);
