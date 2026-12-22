// Real-app check of the "Threads" page (1.3.0, plan 06 AG-7.7) on the check build with the fake Claude, a scratch data dir and
// home, and one project with a Claude cell (a stand-in on a PATH without the user's programs). In order:
//   1. a thread that waits for a permission is under "Needs you"; so is a CLI cell whose agent asks for a permission;
//   2. the taskbar counts both;
//   3. a click on the cell goes to CLI mode and puts the focus in the cell;
//   4. a click on the thread goes to Agent mode and shows the thread;
//   5. once the request is answered the thread is under "Working", and under "Unread" after its turn;
//   6. nothing new in the real profile.
// Prints `ok <check>` for each and `verify-threads-board: ok` at the end. Exit code 1 at the first check that fails.
//
//   npm run build:check && node scripts/verify-threads-board.mjs        (--keep leaves the scratch folder for inspection)
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { cutPath, removeScratch } from './app-env.mjs';
import { seedChatApp, startChatApp } from './chat-app.mjs';
import { bridgeCall, killAppTreeAndWait, mainControl, quitApp, requireBuild } from './real-app.mjs';
import { realProfileMarkers, waitFor } from './tauri-app.mjs';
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
  const board = tid('threads-board');
  const inSection = (section, entry) => `${tid(`board-section-${section}`)} ${tid(entry)}`;
  const openBoard = async () => {
    if (!(await ui.has(board))) await ui.click(tid('rail-tile-threads'));
    await ui.see(board, 'the threads board');
  };
  const mode = (name) => waitFor(page, `window.__mc.useStore.getState().s.settings.appMode === ${js(name)}`, 10000, `${name} mode`);

  await ui.openAgentMode();
  await openBoard();
  const { thread } = await chat.call('start', { projectId, provider: 'claude', permission: 'ask', title: 'Clean up', initialMessage: { text: 'clean up', attachments: [] } });
  const threadEntry = `board-entry-thread-${thread.id}`;
  await ui.see(inSection('needsYou', threadEntry), 'the thread under "Needs you"', 30000);
  console.log('ok a thread that asks needs you');

  // The hooks of the agent, so the wait goes the whole way: status, mark, taskbar.
  const main = await mainControl(page);
  await waitFor(page, `window.__mc.terminals.entries.has(${js(CELL)})`, 30000, 'the terminal of the cell');
  await main.hook(CELL, 'prompt');
  await main.hook(CELL, 'notify', { need: 'permission', immediate: true, tool: 'Bash' });
  const cellEntry = `board-entry-cell-${CELL}`;
  await ui.see(inSection('needsYou', cellEntry), 'the cell under "Needs you"');
  console.log('ok a cell that asks needs you');

  let counts = null;
  for (let tries = 0; tries < 50 && !(counts?.attention >= 2); tries++) {
    counts = await bridgeCall(page.evaluate, 'taskbar', { view: true });
    await new Promise((done) => { setTimeout(done, 100); });
  }
  assert(counts.attention >= 2, `the taskbar counts ${js(counts)}`);
  console.log('ok the taskbar counts both');

  await ui.click(tid(cellEntry));
  await mode('cli');
  await waitFor(page, `document.activeElement?.closest('[data-cell-id]')?.dataset.cellId === ${js(CELL)}`, 10000, 'the focus in the cell');
  console.log('ok the cell opens in CLI mode');

  await ui.openAgentMode();
  await openBoard();
  await ui.click(tid(threadEntry));
  await mode('agent');
  await ui.shown(thread.id);
  await ui.see(tid('chat-view'), 'the chat');
  const request = await ui.request();
  console.log('ok the thread opens in Agent mode');

  await ui.see(tid(`approval-card-${request}`), 'the request');
  await ui.click(tid('approval-option-allowOnce'));
  await openBoard();
  await ui.see(inSection('working', threadEntry), 'the thread under "Working"');
  await ui.see(inSection('unread', threadEntry), 'the thread under "Unread"', 30000);
  console.log('ok an answered thread works, then waits to be read');
}

async function main() {
  requireBuild();
  const markers = realProfileMarkers().join('\n');
  const scratch = mkdtempSync(join(tmpdir(), 'unimux-board-'));
  let child = null;
  try {
    const seed = seedChatApp(scratch, { settings: { agentModeNoticeSeen: true, agentModeIntroDismissed: true } });
    const paths = seedCell(scratch, seed.dataDir);
    const scenario = join(scratch, 'approval.jsonl');
    writeScenario(scenario);
    const app = await startChatApp(seed, { env: { ...paths, UNIMUX_FAKE_SCENARIO_FILE: scenario }, onChild: (c) => { child = c; } });
    await check({ ...app, projectId: seed.projectId });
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
