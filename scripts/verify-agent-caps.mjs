// Real-app check of the limits for agents starting agents (1.3.0, spec 5.5.14) on the check build with the fake providers, a
// scratch data dir and home, and one project with a Claude cell without a role (a stand-in on a PATH without the user's
// programs). The MCP SDK client calls `agents start` with the token of that cell (its --mcp-config file). In order:
//   0. several starts of the cell at once leave the token that works in its config file;
//   1. Settings > Advanced > Other changed settings shows the saved limits;
//   2. nesting 0: a start is refused and Activity says `depthLimit`;
//   3. nesting 2 (set in Settings) and one start a minute: the first start goes, the second is refused with `rateMinute`;
//   4. Activity has the start and both refusals;
//   5. automation paused: unimux asks whether to end that, and after a no it is refused with `paused`;
//   6. Monitor > "..." > "Stop agents started by agents…" and its confirmation stop the started thread, and Activity says so;
//   7. nothing new in the real profile.
// Prints `ok   <check>` for each and `verify-agent-caps: ok` at the end. Exit code 1 at the first check that fails.
//
//   npm run build:check && node scripts/verify-agent-caps.mjs        (--keep leaves the scratch folder for inspection)
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { cutPath, removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const windows = process.platform === 'win32';
const CELL = 'caps-cell';
/** The entry of the Monitor's menu, by its name in English. */
const STOP = 'Stop agents started by agents';
const CAPS = { perProject: 5, maxDepth: 0, perMinute: 1, perDay: 40 };
const ok = (line) => console.log(`ok   ${line}`);

/** One Claude cell without a role; its agent is a stand-in that only waits. */
function seedCell(scratch, dataDir) {
  const bin = join(scratch, 'bin');
  mkdirSync(bin, { recursive: true });
  const cli = join(bin, windows ? 'claude.cmd' : 'claude');
  writeFileSync(cli, windows
    ? '@echo off\r\nif "%~1"=="--version" (echo 2.1.354 ^(Claude Code^)& exit /b 0)\r\nping -n 100000 127.0.0.1 >nul\r\n'
    : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.354 (Claude Code)"; exit 0; fi\nsleep 100000\n');
  if (!windows) chmodSync(cli, 0o755);
  const file = join(dataDir, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.profiles.push({ id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' });
  state.projects[0].tabs[0].cells = [{ id: CELL, name: 'Plain', profileId: 'claude' }];
  writeFileSync(file, js(state));
  return Object.fromEntries(Object.entries(cutPath()).map(([key, value]) => [key, `${bin}${delimiter}${value}`]));
}

/** A turn that is still going on when everything is stopped. */
function writeScenario(file) {
  writeFileSync(file, `${js({ phase: 'turn', n: '*', steps: [{ sleepMs: 120000 }, { text: 'Done.' }, { end: {} }] })}\n`);
}

/** Starts the cell several times at once, as a page does that is loaded again while its cells start: the last start wins. */
async function startAtOnce(page, project) {
  const request = { cellId: CELL, cwd: project, cols: 80, rows: 24, mode: 'new', force: true, profile: { id: 'claude', name: 'Claude', cli: 'claude', args: '', color: '#d97757' } };
  const answers = await page.evaluate(`Promise.all(Array.from({ length: 8 }, () => window.mc.spawnCell(${js(request)})))`);
  assert.ok(answers.every((answer) => answer.ok), js(answers));
}

/** The MCP client of the cell: the token is in the config file its CLI was started with. */
async function connectCell(page, { dataDir, project }) {
  const { url } = await waitFor(page, 'window.mc.getMcpInfo().then((info) => info.running && info)', 30000, 'the MCP server');
  await startAtOnce(page, project);
  const file = join(dataDir, 'mcp', `${CELL}.json`);
  for (let tries = 0; !existsSync(file); tries++) {
    assert.ok(tries < 200, 'the cell got no MCP config');
    await sleep(100);
  }
  const { Authorization } = JSON.parse(readFileSync(file, 'utf8')).mcpServers.unimux.headers;
  const client = new Client({ name: 'verify-agent-caps', version: '1' }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization } } }))
    .catch((error) => { throw new Error(`the token in the MCP config of the cell does not work (${error.code}): ${error.message}`); });
  ok('eight starts of the cell at once leave the live token in its MCP config');
  return client;
}

async function check({ page, chat, ui }, client) {
  /** `agents start` as the cell: the new thread, or the text of the refusal. */
  const start = async () => {
    const args = { action: 'start', agentRef: 'builtin:claude', prompt: 'Look around.' };
    const answer = await client.callTool({ name: 'agents', arguments: args }, undefined, { timeout: 60000 });
    const text = answer.content[0].text;
    return answer.isError ? { refused: text } : JSON.parse(text);
  };
  /** The details of the Activity entries of `action`, once there are `count`. */
  const activity = async (action, count) => {
    const details = await waitFor(page, `(() => {
      const found = window.__mc.useStore.getState().s.automation.events.filter((e) => e.action === ${js(action)}).map((e) => e.detail);
      return found.length >= ${count} ? found : null;
    })()`, 10000, `${count} ${action} in Activity`);
    assert.equal(details.length, count, js(details));
    return details;
  };
  const refusedWith = async (reason, count, text) => {
    const { refused } = await start();
    assert.match(refused ?? 'it started', text);
    const details = await activity('agent_spawn_refused', count);
    assert.equal(details.filter((d) => d.endsWith(`: ${reason}`)).length, 1, js(details));
  };

  const field = (row) => `document.querySelector(${js(`[data-settings-row="advanced.${row}"] input`)})`;
  await ui.click(tid('titlebar-settings'));
  await ui.see(tid('settings-section-advanced'), 'the advanced section');
  await ui.click(tid('settings-section-advanced'));
  await ui.see('[data-settings-row="advanced.leftovers"] [aria-expanded]', 'the other changed settings');
  await ui.click('[data-settings-row="advanced.leftovers"] [aria-expanded]');
  await waitFor(page, `!!${field('capsPerDay')}`, 15000, 'the rows of the limits');
  const shown = [];
  for (const row of ['capsPerProject', 'capsMaxDepth', 'capsPerMinute', 'capsPerDay']) shown.push(await page.evaluate(`${field(row)}.value`));
  assert.deepEqual(shown, Object.values(CAPS).map(String));
  await ui.shot('caps-settings');
  ok(`Settings shows the saved limits (${shown.join(', ')})`);

  await refusedWith('depthLimit', 1, /cannot start agents at this depth/);
  assert.deepEqual(await chat.call('list'), []);
  ok('nesting 0: a start is refused (depthLimit)');

  const save = async (row, cap, value) => {
    await page.evaluate(`(${field(row)}.focus(), ${field(row)}.select(), true)`);
    await page.send('Input.insertText', { text: String(value) });
    await ui.press('Enter', 13);
    await waitFor(page, `window.mc.loadSnapshot().then(({ state }) => state.settings.agentMode.caps.${cap} === ${value})`, 10000, `the saved ${cap}`);
  };
  await save('capsMaxDepth', 'maxDepth', 2);
  const started = await start();
  assert.ok(started.threadId, js(started));
  await refusedWith('rateMinute', 2, /1 per minute/);
  ok('nesting 2, one start a minute: the first start goes, the second is refused (rateMinute)');

  const [spawn] = await activity('agent_spawn', 1);
  assert.match(spawn, /^Plain -> .+ \(depth 1, claude\)$/);
  ok(`Activity has the start ("${spawn}") and both refusals`);

  // A start that a limit refuses anyway asks nothing about the pause.
  await save('capsPerMinute', 'perMinute', 9);
  await page.evaluate(`window.mc.automation('set_paused', { paused: true })`);
  const refused = refusedWith('paused', 3, /stay paused/);
  await ui.see(tid('dialog-mcp-app-deny'), 'the question about the pause');
  await ui.shot('caps-paused');
  await ui.click(tid('dialog-mcp-app-deny'));
  await refused;
  ok('automation paused: a start asks whether to end that, and the user keeps the pause (paused)');

  await ui.click(tid('settings-close'));
  const status = (is) => waitFor(page, `window.mc.chat.list().then((all) => all.find((t) => t.id === ${js(started.threadId)})?.status === ${js(is)})`, 30000, `the thread ${is}`);
  await status('working');
  // The Monitor has it in its "..." menu: on the right in Agent mode, behind its tile or the "..." of the rail in CLI.
  const places = [tid('right-tab-monitor'), tid('rail-tile-monitor'), tid('rail-more')];
  const place = await page.evaluate(`${js(places)}.find((selector) => !!document.querySelector(selector)) ?? null`);
  assert.ok(place, 'a way to the Monitor');
  await ui.click(place);
  if (place === tid('rail-more')) { await ui.see(tid('rail-more-monitor'), 'the Monitor under "..."'); await ui.click(tid('rail-more-monitor')); }
  await ui.see(tid('monitor-more'), 'the menu of the Monitor');
  await ui.click(tid('monitor-more'));
  await ui.see(tid('context-menu'), 'its entries');
  await ui.shot('caps-monitor-menu');
  await page.evaluate(`(() => {
    const items = [...document.querySelectorAll(${js(`${tid('context-menu')} [role="menuitem"]`)})];
    const item = items.find((el) => el.textContent.includes(${js(STOP)}));
    if (!item) throw new Error('no "' + ${js(STOP)} + '" in ' + items.map((el) => el.textContent).join(', '));
    item.click();
    return true;
  })()`);
  await ui.see(tid('confirm-ok'), 'the confirmation');
  await ui.shot('caps-stop-question');
  await ui.click(tid('confirm-ok'));
  await status('stopped');
  assert.deepEqual(await activity('agents_stopped', 1), ['1']);
  ok('Monitor > Stop agents started by agents stops the started thread, and Activity has agents_stopped');
}

async function main() {
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-agent-caps-'));
  let child = null;
  let client = null;
  try {
    const seed = seedChatApp(scratch, { agentMode: { caps: CAPS }, settings: { agentModeNoticeSeen: true, agentModeIntroDismissed: true } });
    const paths = seedCell(scratch, seed.dataDir);
    const scenario = join(scratch, 'long-turn.jsonl');
    writeScenario(scenario);
    const env = { ...paths, MC_FEATURES: 'agentMode=on', UNIMUX_FAKE_SCENARIO_FILE: scenario };
    const app = await startChatApp(seed, { env, onChild: (c) => { child = c; } });
    client = await connectCell(app.page, seed);
    await check(app, client);
    await client.close();
    client = null;
    assert.ok(await quitApp({ child, evaluate: app.page.evaluate }), 'the app did not quit by itself');
    app.page.close();
    assert.equal(realProfileMarkers().join('\n'), markers, 'the real profile changed');
  } finally {
    await client?.close().catch(() => undefined);
    await killAppTreeAndWait(child);
    if (process.argv.includes('--keep')) console.error(`kept ${scratch}`);
    else removeScratch(scratch);
  }
  console.log('verify-agent-caps: ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
