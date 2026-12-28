// Real-app check of the rail pins (1.3.0, plan 03 SH-2.2, spec 8.5 `verify-rail-pins`): the check build with Agent mode
// switched on (MC_FEATURES, dev-overrides builds only), a scratch data dir and home, and a 1.2.8-style state with
// `settings.sidePanels = { monitor: true }` and no `settings.railPins`. It checks that:
//   - both modes have their list and the pages on the left, and the same tools in the same places at the right edge: an icon
//     opens the panel, and the same one closes it;
//   - Usage and MCP servers are pinned through the "..." menu (the pin button of the row) and get a tile;
//   - the Dashboard is unpinned through the context menu of its tile and the tile goes away;
//   - the "..." menu still opens the Dashboard, and the "..." tile is then marked aria-current="page";
//   - a page takes the whole width, the side panel button shows the panel beside it, and its own tile closes it;
//   - a short window (280 px) keeps the home tile and the "..." tile on screen with fewer pinned tiles, nothing overlapping;
//   - the pins survive a restart on the same data dir, and the saved `settings.sidePanels` is { monitor: true }
//     (1.2.8 keeps reading it).
// Each check prints `OK <name>`; the last line is `verify-rail-pins: all checks passed`.
//
//   npm run build:check
//   node scripts/verify-rail-pins.mjs [--keep]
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

const scratch = mkdtempSync(join(tmpdir(), 'unimux-rail-pins-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'project');
for (const dir of [dataDir, project]) mkdirSync(dir, { recursive: true });
writeFileSync(join(dataDir, 'state.json'), js({
  version: 1, activeProjectId: 'p',
  projects: [{ id: 'p', name: 'Rail pins', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
    id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] },
    cells: [{ id: 'rail-cell', name: 'Shell', profileId: 'shell' }],
  }] }],
  profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
  snippets: [], presets: [],
  settings: { language: 'en', fontSize: 13, shell: isMac ? 'zsh' : 'powershell', lastProfileId: 'shell', backgroundLoad: 'off', sidePanels: { monitor: true } },
}));

let child = null;
let page = null;

async function start() {
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port, extraEnv: { MC_FEATURES: 'agentMode=on' } });
  page = await connectPage(port, { timeoutMs: 60000 });
  await waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 60000, 'renderer ready');
  await waitFor(page, `!!document.querySelector(${js(tid('rail-more'))})`, 60000, 'the rail');
}

const ok = (name) => console.log(`OK ${name}`);
function assert(cond, name) {
  if (!cond) throw new Error(`FAIL ${name}`);
  ok(name);
}

const has = (id) => `!!document.querySelector(${js(tid(id))})`;
/** A click on an element (by test id). */
const click = (id) => page.evaluate(`(() => { const el = document.querySelector(${js(tid(id))}); if (!el) throw new Error('missing ' + ${js(id)}); el.click(); return true; })()`);
/** The page ids of the rail's tiles, top to bottom. */
const TILE_IDS = `Array.from(document.querySelectorAll(${js(`${tid('rail-tiles')} ${tidStart('rail-tile-')}`)})).map((el) => el.dataset.testid.slice('rail-tile-'.length))`;
const tileIds = () => page.evaluate(TILE_IDS);
/** Opens the "..." menu (if it is not open) and waits for its rows. */
async function openMore() {
  if (!(await page.evaluate(`document.querySelector(${js(tid('rail-more'))})?.getAttribute('aria-expanded') === 'true'`))) await click('rail-more');
  await waitFor(page, `!!document.querySelector(${js(tidStart('rail-more-'))})`, 5000, 'the "..." menu rows');
}
/** Closes the "..." menu with Esc (when it is open). */
async function closeMore() {
  if (!(await page.evaluate(`document.querySelector(${js(tid('rail-more'))})?.getAttribute('aria-expanded') === 'true'`))) return;
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await waitFor(page, `document.querySelector(${js(tid('rail-more'))})?.getAttribute('aria-expanded') !== 'true'`, 5000, 'the "..." menu closed');
}
/** A right click on a tile, at its centre (the tile menu opens at the pointer). */
const contextMenuOn = (id) => page.evaluate(`(() => {
  const el = document.querySelector(${js(tid(id))});
  if (!el) throw new Error('missing ' + ${js(id)});
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  return true;
})()`);
/** The box of an element (by test id), or null. */
const box = (id) => page.evaluate(`(() => { const el = document.querySelector(${js(tid(id))}); if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })()`);
const modeIs = (mode) => `document.querySelector(${js(tid(`mode-switch-${mode}`))})?.getAttribute('aria-checked') === 'true'`;
/** Keys sorted, so two objects compare by their content. */
const sorted = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]])) : o);

/** The tools in the order of their icons, the same in both modes. */
const TOOLS = ['files', 'git', 'db', 'ssh', 'monitor', 'library'];
/** Every tool is at the right edge and none on the left, and an icon opens its panel and closes it again. */
async function checkTools(mode) {
  const icons = await page.evaluate(`Array.from(document.querySelectorAll(${js(`${tid('tool-strip')} [role="tab"]`)})).map((el) => el.dataset.testid.slice('right-tab-'.length))`);
  assert(js(icons.slice(0, TOOLS.length)) === js(TOOLS), `the tools stand at the right edge in ${mode} mode (${icons.join(', ')})`);
  const tiles = await tileIds();
  assert(!tiles.some((id) => TOOLS.includes(id)), `no tool on the left in ${mode} mode (${tiles.join(', ')})`);
  await click('right-tab-monitor');
  await waitFor(page, has('monitor-panel'), 15000, 'the Monitor on the right');
  await click('right-tab-monitor');
  await waitFor(page, `document.querySelector(${js(tid('right-tab-monitor'))})?.getAttribute('aria-selected') === 'false'`, 5000, 'the panel closed by the same icon');
}

let failed = false;
try {
  await start();
  await waitFor(page, modeIs('cli'), 15000, 'CLI mode at the first start');

  // The tools are on the right, never on the left. The seed has 1.2.8's Monitor switch on, which gave the rail a tile.
  await checkTools('CLI');
  assert((await tileIds())[0] === 'projects', 'the projects are the first tile in CLI mode');
  assert(!(await page.evaluate(has('rail-tile-usage'))), 'no Usage tile before it is pinned');

  // Pin Usage from the "..." menu.
  await openMore();
  assert(await page.evaluate(`document.querySelector(${js(tid('rail-more-usage-pin'))})?.getAttribute('aria-pressed') === 'false'`), 'Usage is listed unpinned in the "..." menu');
  await click('rail-more-usage-pin');
  await waitFor(page, has('rail-tile-usage'), 5000, 'the Usage tile');
  ok('pinning Usage in the "..." menu adds its tile');
  await click('rail-more-mcpServers-pin');
  await waitFor(page, has('rail-tile-mcpServers'), 5000, 'the tile of the MCP servers');
  await closeMore();

  // Unpin the Dashboard through the menu of its tile.
  await contextMenuOn('rail-tile-dashboard');
  await waitFor(page, has('rail-tile-menu-unpin'), 5000, 'the tile menu');
  await click('rail-tile-menu-unpin');
  await waitFor(page, `!${has('rail-tile-dashboard')}`, 5000, 'the Dashboard tile gone');
  ok('unpinning the Dashboard from its tile menu removes the tile');

  // The "..." menu still opens the unpinned Dashboard, and the "..." tile stands for it.
  await openMore();
  await click('rail-more-dashboard');
  await waitFor(page, has('dashboard-view'), 15000, 'the Dashboard');
  ok('the "..." menu opens the unpinned Dashboard');
  await waitFor(page, `document.querySelector(${js(tid('rail-more'))})?.getAttribute('aria-current') === 'page'`, 5000, 'the "..." tile current');
  ok('the "..." tile is aria-current while the Dashboard has no tile');
  // Back to the work, so the rail has no current "..." for the rest.
  await click('rail-tile-projects');
  await waitFor(page, `document.querySelector(${js(tid('rail-more'))})?.getAttribute('aria-current') !== 'page'`, 5000, 'the "..." tile no longer current');

  // Agent mode has its own rail.
  await page.evaluate(`document.querySelector(${js(tid('mode-switch-agent'))}).click()`);
  await waitFor(page, `${modeIs('agent')} && ${has('rail-tile-agents')}`, 15000, 'the Agent rail');
  const agentTiles = await tileIds();
  assert(agentTiles[0] === 'agents', `the Agents home is the first tile in Agent mode (${agentTiles.join(', ')})`);
  await checkTools('Agent');

  // One rule: a page (under the line) takes the whole width, and the panel on the left is back with the work.
  const line = await box('rail-divider');
  const agents = await box('rail-tile-agents');
  const dashboard = await box('rail-tile-dashboard');
  assert(!!line && agents.bottom <= line.top && line.bottom <= dashboard.top, 'a line stands between the agents and the pages');
  await waitFor(page, has('side-panel-agents'), 15000, 'the Agents panel');
  const sidebar = `document.querySelector(${js(tid('sidebar'))}).getBoundingClientRect().width`;
  const brand = `document.querySelector(${js(tid('titlebar-sidebar'))}).getAttribute('aria-pressed')`;
  const seen = `getComputedStyle(document.querySelector(${js(tid('side-panel-agents'))})).visibility`;
  const wide = await page.evaluate(sidebar);
  const inside = await page.evaluate(`document.querySelector(${js(tid('side-panel-agents'))}).getBoundingClientRect().width`);
  await click('rail-tile-dashboard');
  await waitFor(page, `${has('dashboard-view')} && ${sidebar} === 48 && ${seen} === 'hidden' && ${brand} === 'false'`, 15000, 'the Dashboard on the whole width');
  assert(await page.evaluate(`document.querySelector(${js(tid('side-panel-agents'))}).getBoundingClientRect().width === ${inside}`), 'the panel that stepped aside keeps its width');
  await click('titlebar-sidebar');
  await waitFor(page, `${sidebar} === ${wide} && ${seen} === 'visible' && ${brand} === 'true'`, 5000, 'the panel beside the page');
  await click('titlebar-sidebar');
  await waitFor(page, `${sidebar} === 48`, 5000, 'the page alone again');
  assert(await page.evaluate('window.__mc.useStore.getState().s.sidebarCollapsed === false'), 'the stored fold stays as it was');
  await click('rail-tile-dashboard');
  await waitFor(page, `!${has('dashboard-view')} && ${sidebar} === ${wide} && ${seen} === 'visible'`, 5000, 'the panel back with the work');
  ok('a page takes the whole width and its own tile closes it');
  await page.evaluate(`document.querySelector(${js(tid('mode-switch-cli'))}).click()`);
  await waitFor(page, `${modeIs('cli')} && ${has('rail-tile-projects')}`, 15000, 'the CLI rail back');

  // A short window: home and "..." stay, the pinned tiles that do not fit move into the "..." menu.
  // The Dashboard is pinned again first, so the CLI rail has more tiles than a 280 px window holds.
  await openMore();
  await click('rail-more-dashboard-pin');
  await waitFor(page, has('rail-tile-dashboard'), 5000, 'the Dashboard tile back');
  await closeMore();
  const pinsBefore = await tileIds();
  const width = await page.evaluate('window.innerWidth');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: 280, deviceScaleFactor: 0, mobile: false });
  await waitFor(page, `${TILE_IDS}.length < ${pinsBefore.length}`, 5000, 'fewer tiles in a short window');
  const shortTiles = await tileIds();
  ok(`a 280 px window shows ${shortTiles.length} of ${pinsBefore.length} tiles`);
  const innerHeight = await page.evaluate('window.innerHeight');
  const home = await box('rail-tile-projects');
  const more = await box('rail-more');
  assert(!!home && home.top >= 0 && home.bottom <= innerHeight, 'the home tile stays on screen');
  assert(!!more && more.top >= 0 && more.bottom <= innerHeight, 'the "..." tile stays on screen');
  const last = await box(`rail-tile-${shortTiles.at(-1)}`);
  assert(!!last && last.bottom <= more.top + 0.5, 'the last tile ends above the "..." tile');
  assert(shortTiles.every((id, i) => id === pinsBefore[i]), `the shown tiles are the first ones in rail order (${shortTiles.join(', ')})`);
  await openMore();
  const hidden = pinsBefore.filter((id) => !shortTiles.includes(id));
  assert(await page.evaluate(`${js(hidden)}.every((id) => !!document.querySelector('[data-testid="rail-more-' + id + '"]'))`), `the hidden tiles are in the "..." menu (${hidden.join(', ')})`);
  await closeMore();
  await page.send('Emulation.clearDeviceMetricsOverride');
  await waitFor(page, `${TILE_IDS}.length === ${pinsBefore.length}`, 5000, 'every tile back at full height');
  ok('every tile comes back at full height');

  // The pins survive a restart, and sidePanels keeps what 1.2.8 reads.
  await sleep(500);
  await quitApp({ child, evaluate: page.evaluate });
  page.close();
  await start();
  await waitFor(page, `${TILE_IDS}.length === ${pinsBefore.length}`, 15000, 'the rail after the restart');
  const after = await tileIds();
  assert(js(after) === js(pinsBefore), `the same pins after a restart (${after.join(', ')})`);
  const saved = await page.evaluate('window.mc.loadState().then((s) => s.settings)');
  assert(js(sorted(saved.sidePanels)) === js({ monitor: true }), `settings.sidePanels is ${js(saved.sidePanels)}`);
  console.log('verify-rail-pins: all checks passed');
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
