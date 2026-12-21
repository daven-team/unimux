// Real-app check of the Agent / CLI mode switch (1.3.0, plan 03 SH-1.2, spec 8.5 `verify-mode-switch`): the check build with
// Agent mode switched on (MC_FEATURES, dev-overrides builds only), a scratch data dir and home, one project with a grid that
// holds one shell cell. It checks that:
//   - a user who never switches to Agent mode loads no Agent chunk;
//   - Agent mode hides the grid (it stays mounted), shows the Agent workspace and drops the grid tabs from the strip;
//   - a command started in the grid keeps writing while Agent mode is in front (its output is there on the way back);
//   - Settings stays in front across a switch, in both directions;
//   - Ctrl+Shift+A (Cmd+Shift+A on macOS) toggles the mode;
//   - the chosen mode survives a restart on the same data dir.
// Each check prints `OK <name>`; the last line is `verify-mode-switch: all checks passed`.
//
//   npm run build:check
//   node scripts/verify-mode-switch.mjs [--keep]
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { killAppTreeAndWait, quitApp, requireBuild } from './real-app.mjs';
import { connectPage, freePort, launchApp, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const keep = process.argv.includes('--keep');
const isMac = process.platform === 'darwin';

requireBuild();

const scratch = mkdtempSync(join(tmpdir(), 'unimux-mode-switch-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'project');
for (const dir of [dataDir, project]) mkdirSync(dir, { recursive: true });
const CELL = 'mode-cell';
writeFileSync(join(dataDir, 'state.json'), js({
  version: 1, activeProjectId: 'p',
  projects: [{ id: 'p', name: 'Mode switch', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
    id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] },
    cells: [{ id: CELL, name: 'Shell', profileId: 'shell' }],
  }] }],
  profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
  snippets: [], presets: [],
  settings: { language: 'en', fontSize: 13, shell: isMac ? 'zsh' : 'powershell', lastProfileId: 'shell', backgroundLoad: 'off' },
}));

let child = null;
let page = null;

async function start() {
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port, extraEnv: { MC_FEATURES: 'agentMode=on' } });
  page = await connectPage(port, { timeoutMs: 60000 });
  await waitFor(page, `!!document.querySelector(${js(tid('mode-switch'))})`, 60000, 'the mode switch');
}

const ok = (name) => console.log(`OK ${name}`);
function assert(cond, name) {
  if (!cond) throw new Error(`FAIL ${name}`);
  ok(name);
}

/** A click on an element (by test id selector). */
const click = (selector) => page.evaluate(`(() => { const el = document.querySelector(${js(selector)}); if (!el) throw new Error('missing ' + ${js(selector)}); el.click(); return true; })()`);
/** The display of an element (by test id selector), or null when it is not in the page. */
const displayOf = (selector) => `(() => { const el = document.querySelector(${js(selector)}); return el ? getComputedStyle(el).display : null; })()`;
/** The whole buffer of the cell's terminal as text. */
const cellText = `(() => { const t = window.__mc.terminals.xterm(${js(CELL)}); if (!t) return ''; const b = t.buffer.active; const out = []; for (let y = 0; y < b.length; y++) out.push(b.getLine(y)?.translateToString(true) ?? ''); return out.join('\\n'); })()`;
/** Types a command into the cell and presses Enter. */
const typeInCell = (text) => page.evaluate(`(window.__mc.terminals.paste(${js(CELL)}, ${js(text)}, true), true)`);
/** The mode switch key: Ctrl+Shift+A on Windows, Cmd+Shift+A on macOS, sent as real key events to the page. */
async function pressModeKey() {
  await page.evaluate(`(document.activeElement instanceof HTMLElement && document.activeElement.blur(), true)`);
  const modifiers = (isMac ? 4 : 2) | 8; // Meta or Ctrl, plus Shift
  const key = { modifiers, key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 };
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}
const modeIs = (mode) => `document.querySelector(${js(tid(`mode-switch-${mode}`))})?.getAttribute('aria-checked') === 'true'`;
const AGENT_SHOWN = `${displayOf(tid('terminal-workspace'))} === 'none' && ${displayOf(tid('agent-workspace'))} === 'flex'`;
const GRID_SHOWN = `${displayOf(tid('terminal-workspace'))} === 'flex'`;
const GRID_TABS = `document.querySelectorAll(${js(`${tid('workspace-tabs')} ${tidStart('workspace-tab-')}[data-kind="grid"]`)}).length`;
const agentChunkLoaded = `performance.getEntriesByType('resource').some((e) => /AgentMain/.test(e.name))`;

let failed = false;
try {
  await start();
  await waitFor(page, modeIs('cli'), 15000, 'CLI mode at the first start');
  await waitFor(page, `!!window.__mc.terminals.xterm(${js(CELL)})`, 60000, 'the shell cell');
  await sleep(2000); // the shell prints its prompt

  // CLI-only users load no Agent chunk.
  assert(!(await page.evaluate(agentChunkLoaded)), 'no Agent chunk before the first switch');
  assert((await page.evaluate(GRID_TABS)) === 1, 'the grid tab shows in CLI mode');

  // A command started in the grid keeps writing while Agent mode is in front.
  await typeInCell(isMac
    ? 'for i in 0 1 2 3 4 5 6 7; do echo "tick$i"; sleep 0.5; done'
    : 'for ($i=0;$i -lt 8;$i++){ Write-Output "tick$i"; Start-Sleep -Milliseconds 500 }');
  await click(tid('mode-switch-agent'));
  await waitFor(page, AGENT_SHOWN, 15000, 'the Agent workspace in front');
  ok('Agent mode hides the grid and shows the Agent workspace');
  await waitFor(page, `${GRID_TABS} === 0`, 5000, 'no grid tabs in the strip');
  ok('no grid tabs in the Agent strip');
  await waitFor(page, `!!document.querySelector(${js(tid('agent-main'))})`, 15000, 'the Agent placeholder');
  assert(await page.evaluate(agentChunkLoaded), 'the Agent chunk loads on the first switch');
  assert(!!(await page.evaluate(`!!window.__mc.terminals.xterm(${js(CELL)})`)), 'the grid cell stays mounted in Agent mode');
  await sleep(4500);
  await click(tid('mode-switch-cli'));
  await waitFor(page, GRID_SHOWN, 10000, 'the grid back in front');
  await waitFor(page, `${GRID_TABS} === 1`, 5000, 'the grid tab back in the strip');
  await waitFor(page, `${cellText}.includes('tick7')`, 15000, 'the output written while the grid was hidden');
  ok('output arrived while the grid was hidden');

  // Settings stays in front across a switch.
  await page.evaluate(`(window.__mc.useStore.getState().setUi({ settingsTabOpen: true, settingsActive: true }), true)`);
  await waitFor(page, `${displayOf(tid('settings-workspace'))} === 'flex'`, 15000, 'Settings in front');
  await click(tid('mode-switch-agent'));
  await waitFor(page, modeIs('agent'), 5000, 'Agent mode chosen over Settings');
  await sleep(300);
  assert(await page.evaluate(`${displayOf(tid('settings-workspace'))} === 'flex' && ${displayOf(tid('agent-workspace'))} === 'none' && ${displayOf(tid('terminal-workspace'))} === 'none'`), 'Settings stays in front when switching to Agent mode');
  await click(tid('mode-switch-cli'));
  await waitFor(page, modeIs('cli'), 5000, 'CLI mode chosen over Settings');
  await sleep(300);
  assert(await page.evaluate(`${displayOf(tid('settings-workspace'))} === 'flex' && ${displayOf(tid('terminal-workspace'))} === 'none'`), 'Settings stays in front when switching to CLI mode');
  await page.evaluate(`(window.__mc.useStore.getState().setUi({ settingsTabOpen: false, settingsActive: false }), true)`);
  await waitFor(page, GRID_SHOWN, 5000, 'the grid after Settings closed');

  // The shortcut toggles the mode.
  await pressModeKey();
  await waitFor(page, `${modeIs('agent')} && ${AGENT_SHOWN}`, 5000, 'Agent mode after the shortcut');
  ok(`${isMac ? 'Cmd' : 'Ctrl'}+Shift+A switches to Agent mode`);
  await pressModeKey();
  await waitFor(page, `${modeIs('cli')} && ${GRID_SHOWN}`, 5000, 'CLI mode after the shortcut');
  ok(`${isMac ? 'Cmd' : 'Ctrl'}+Shift+A switches back to CLI mode`);

  // The choice survives a restart.
  await click(tid('mode-switch-agent'));
  await waitFor(page, `window.__mc.useStore.getState().s.settings.appMode === 'agent'`, 5000, 'Agent mode saved');
  await sleep(500);
  await quitApp({ child, evaluate: page.evaluate });
  page.close();
  await start();
  await waitFor(page, `${modeIs('agent')} && ${AGENT_SHOWN}`, 30000, 'Agent mode after the restart');
  ok('the mode survives a restart');
  console.log('verify-mode-switch: all checks passed');
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  try { page?.close(); } catch { /* already closed */ }
  await killAppTreeAndWait(child);
  if (!keep) removeScratch(scratch);
  else console.log(`scratch kept: ${scratch}`);
}
process.exit(failed ? 1 : 0);
