// Real-app check of who needs the user in the list of agents (1.3.0) on the check build with the fake Claude, a scratch data dir
// and home, and one project with a Claude cell (a stand-in on a PATH without the user's programs). In order:
//   1. a chat that waits for a permission is in the group on top of the list; so is a CLI cell whose agent asks for a permission;
//   2. the group, the tile of the rail and the taskbar have one number;
//   3. a click on the cell goes to CLI mode, puts the focus in the cell and leaves one on the tile of the projects;
//   4. a click on the chat shows it; its row stays in the group with the mark while the count falls;
//   5. once the request is answered the chat leaves the group, its agent works, and has an unread answer after the turn;
//   6. the head of a chat says whole which one it is while there is room, in all six languages, also with no name of its own;
//   7. nothing new in the real profile.
// Prints `ok <check>` for each and `verify-threads-board: ok` at the end. Exit code 1 at the first check that fails.
//
//   npm run build:check && node scripts/verify-threads-board.mjs        (--keep leaves the scratch folder for inspection)
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { cutPath, removeScratch, standInClis } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { bridgeCall, killAppTreeAndWait, mainControl, quitApp, requireBuild } from './real-app.mjs';
import { realProfileMarkers, sleep, waitFor } from './tauri-app.mjs';
import { tid } from './testids.mjs';

const js = JSON.stringify;
const windows = process.platform === 'win32';
const CELL = 'board-cell';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** One Claude cell beside the chat; its agent is a stand-in that only waits. */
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
  state.projects[0].tabs[0].cells = [{ id: CELL, name: 'Coordinator', profileId: 'claude' }];
  writeFileSync(file, js(state));
  return Object.fromEntries(Object.entries(cutPath()).map(([key, value]) => [key, `${bin}${delimiter}${value}`]));
}

const LANGUAGES = ['pl', 'en', 'de', 'es', 'fr', 'pt'];

/** Which chat it is stands whole in the head while there is room, in every language; without room its name is cut, not the head. */
async function checkSwitch({ page, chat, ui, projectId }) {
  const size = (width, height) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const speak = async (language) => {
    await page.evaluate(`(window.__mc.useStore.setState((st) => ({ s: { ...st.s, settings: { ...st.s.settings, language: ${js(language)} } } })), true)`);
    await waitFor(page, `document.documentElement.lang === ${js(language)}`, 5000, `the app in ${language}`);
    // The widths move for a moment.
    await sleep(400);
  };
  const look = () => page.evaluate(`(() => {
    const head = document.querySelector(${js(tid('chat-header'))});
    const label = head.querySelector(${js(`${tid('chat-switch')} > span`)});
    const row = head.firstElementChild;
    const free = [...row.children].find((el) => !el.textContent && !el.children.length && getComputedStyle(el).flexGrow === '1');
    return { text: label.textContent, isWhole: label.scrollWidth <= label.clientWidth, free: Math.round(free.getBoundingClientRect().width), fits: row.scrollWidth <= row.clientWidth };
  })()`);
  let cuts = 0;
  const everywhere = async (what) => {
    for (const language of LANGUAGES) {
      await size(1400, 900);
      await speak(language);
      const wide = await look();
      assert(wide.isWhole && wide.fits, `${what}, ${language}, 1400: ${js(wide)}`);
      const told = [];
      for (const [width, height] of [[1000, 700], [800, 500]]) {
        await size(width, height);
        await sleep(400);
        const narrow = await look();
        assert((narrow.isWhole || narrow.free <= 1) && narrow.fits, `${what}, ${language}, ${width}: ${js(narrow)}`);
        if (!narrow.isWhole) cuts++;
        told.push(`${narrow.isWhole ? 'whole' : 'cut'} at ${width}`);
      }
      console.log(`   ${what}, ${language}: ${js(wide.text)} ${wide.free} px free at 1400, ${told.join(', ')}`);
    }
    await size(1400, 900);
    await speak('en');
  };
  await ui.openAgentMode();
  await ui.newFrom('chat-builtin-codex');
  await ui.see(tid('chat-welcome'), 'the empty main chat');
  await everywhere('the draft of a main chat');
  const { thread } = await chat.call('start', { projectId, provider: 'codex', permission: 'ask', place: 'main' });
  await ui.openThread(thread.id, 'builtin-codex');
  await everywhere('a main chat without a name');
  // Beside an open panel a longer name has no room: only then it is cut.
  await chat.call('rename', thread.id, 'The cart and the payments of the shop');
  await waitFor(page, `document.querySelector(${js(tid('chat-switch'))})?.textContent.includes('payments')`, 5000, 'the name in the head');
  await size(1000, 700);
  if (await page.evaluate(`document.querySelector(${js(tid('titlebar-right-panel'))}).getAttribute('aria-pressed') !== 'true'`)) await ui.click(tid('titlebar-right-panel'));
  await sleep(400);
  await everywhere('a main chat with a name');
  assert(cuts > 0, 'the name was never cut: nothing was narrow enough to tell');
  console.log('ok the head says whole which chat it is');
}

/** A turn that asks for a permission and works some seconds more once it has it. */
function writeScenario(file) {
  writeFileSync(file, `${js({ phase: 'turn', n: '*', steps: [
    { toolUse: { name: 'Bash', input: { command: 'rm -rf build', description: 'Delete the build folder' } } },
    { mcp: { tool: 'approval' }, branch: '/behavior', cases: {
      allow: [{ toolResult: { content: '', output: { stdout: '', stderr: '', interrupted: false } } }, { sleepMs: 5000 }, { text: 'The build folder is gone.' }],
      deny: [{ toolResult: { content: '$answer', isError: true } }],
    } },
    { end: {} },
  ] })}\n`);
}

async function check(run) {
  const { page, chat, ui, projectId } = run;
  const mode = (name) => waitFor(page, `window.__mc.useStore.getState().s.settings.appMode === ${js(name)}`, 10000, `${name} mode`);
  const inGroup = (id) => `${tid('needs-group')} ${tid(id)}`;
  /** The number of a badge; none is 0. */
  const number = (selector) => `Number(document.querySelector(${js(selector)})?.textContent ?? 0)`;
  const badgeOf = (tile) => `${tid(`rail-tile-${tile}`)} ${tid('rail-badge')}`;
  const counted = (tile, count) => waitFor(page, `${number(tid('needs-count'))} === ${count} && ${number(badgeOf(tile))} === ${count}`, 15000, `${count} on the group and on the tile of ${tile}`);
  // The page believes it has the focus (a window off screen never gets it): what is in front counts as seen.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });

  await ui.openAgentMode();
  const { thread } = await chat.call('start', { projectId, place: 'main', provider: 'claude', permission: 'ask', title: 'Clean up', initialMessage: { text: 'clean up', attachments: [] } });
  const row = `thread-item-${thread.id}`;
  await ui.see(inGroup(row), 'the chat in the group', 30000);
  assert((await page.evaluate(`document.querySelectorAll(${js(`${tid(row)}, ${tid('agent-item-builtin-claude')}`)}).length`)) === 1, 'the chat is listed twice');
  console.log('ok a chat that asks needs you');

  // The hooks of the agent, so the wait goes the whole way: status, mark, taskbar.
  const main = await mainControl(page);
  await waitFor(page, `window.__mc.terminals.entries.has(${js(CELL)})`, 30000, 'the terminal of the cell');
  await main.hook(CELL, 'prompt');
  await main.hook(CELL, 'notify', { need: 'permission', immediate: true, tool: 'Bash' });
  const cellRow = `need-cell-${CELL}`;
  await ui.see(inGroup(cellRow), 'the cell in the group');
  console.log('ok a cell that asks needs you');

  await counted('agents', 2);
  let counts = null;
  for (let tries = 0; tries < 50 && counts?.attention !== 2; tries++) {
    counts = await bridgeCall(page.evaluate, 'taskbar', { view: true });
    await new Promise((done) => { setTimeout(done, 100); });
  }
  assert(counts.attention === 2, `the taskbar counts ${js(counts)}`);
  console.log('ok the group, the tile and the taskbar have one number');

  await ui.click(tid(cellRow));
  await mode('cli');
  await waitFor(page, `document.activeElement?.closest('[data-cell-id]')?.dataset.cellId === ${js(CELL)}`, 10000, 'the focus in the cell');
  await waitFor(page, `${number(badgeOf('projects'))} === 1`, 10000, 'the chat on the tile of the projects');
  console.log('ok the cell opens in CLI mode');

  await ui.openAgentMode();
  await ui.see(inGroup(row), 'the chat in the group again');
  await ui.click(inGroup(row));
  await ui.shown(thread.id);
  await ui.see(tid('chat-view'), 'the chat');
  await ui.see(inGroup(row), 'the open chat still in its place');
  await counted('agents', 1);
  const request = await ui.request();
  console.log('ok the chat opens, keeps its place and is not counted');

  await ui.see(tid(`approval-card-${request}`), 'the request');
  await ui.click(tid('approval-option-allowOnce'));
  const agentRow = tid('agent-item-builtin-claude');
  await ui.gone(inGroup(row), 'answered chat in the group');
  await ui.see(`${agentRow} [data-mood="working"]`, 'the agent at work');
  // Another view in front, so the answer is one that nobody read.
  await ui.openPage('usage', 'usage-page');
  await waitFor(page, `${number(`${agentRow} ${tid('list-row-unread')}`)} > 0`, 30000, 'the unread answer');
  console.log('ok an answered chat works, then has an unread answer');
}

async function main() {
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-board-'));
  let child = null;
  try {
    const seed = seedChatApp(scratch, { settings: { agentModeNoticeSeen: true, agentModeIntroDismissed: true } });
    const paths = seedCell(scratch, seed.dataDir);
    // Codex is signed in too: a new chat of it opens at once.
    mkdirSync(join(scratch, 'home', '.codex'), { recursive: true });
    writeFileSync(join(scratch, 'home', '.codex', 'auth.json'), js({ OPENAI_API_KEY: 'fake-key' }));
    const scenario = join(scratch, 'approval.jsonl');
    writeScenario(scenario);
    const app = await startChatApp(seed, { env: { ...paths, UNIMUX_CODEX_PATH: standInClis(scratch).UNIMUX_CODEX_PATH, MC_USAGE_CODEX_URL: 'http://127.0.0.1:9/usage', UNIMUX_FAKE_SCENARIO_FILE: scenario }, onChild: (c) => { child = c; } });
    await check({ ...app, projectId: seed.projectId });
    await checkSwitch({ ...app, projectId: seed.projectId });
    assert(await quitApp({ child, evaluate: app.page.evaluate }), 'the app did not quit by itself');
    app.page.close();
    const after = realProfileMarkers().join('\n');
    assert(after === markers, `the real profile changed\nbefore:\n${markers}\nafter:\n${after}`);
  } finally {
    await killAppTreeAndWait(child);
    if (process.argv.includes('--keep')) console.error(`kept ${scratch}`);
    else removeScratch(scratch);
  }
  console.log('verify-threads-board: ok');
}

main().then(() => process.exit(0), (error) => {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
});
