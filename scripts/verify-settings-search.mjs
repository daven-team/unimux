// Real-app check of the Settings search (1.3.0, plan 03 SH-4.3, spec 8.5 `verify-settings-search`): the check build in Polish
// on a scratch data dir and home. It checks that:
//   - the search lists the rows of every section without the old DOM filter, ignoring diacritics;
//   - Enter opens the first hit, marks its row with data-search-match and the mark goes away after 1.5 s;
//   - a click on a hit opens its section and focuses the control of the row;
//   - at the minimum window a hit scrolls its section, never the window (the title bar stays in it);
//   - a keyboard shortcut is found, and a query without hits says so.
// Each check prints `OK <name>`; the last line is `verify-settings-search: all checks passed`.
//
//   npm run build:check
//   node scripts/verify-settings-search.mjs [--keep]
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeScratch } from './app-env.mjs';
import { killAppTreeAndWait, requireBuild } from './real-app.mjs';
import { connectPage, freePort, launchApp, sleep, waitFor } from './tauri-app.mjs';
import { tid, tidStart } from './testids.mjs';

const js = JSON.stringify;
const keep = process.argv.includes('--keep');

requireBuild();

const scratch = mkdtempSync(join(tmpdir(), 'unimux-settings-search-'));
const dataDir = join(scratch, 'data');
const project = join(scratch, 'project');
for (const dir of [dataDir, project]) mkdirSync(dir, { recursive: true });
writeFileSync(join(dataDir, 'state.json'), js({
  version: 1, activeProjectId: 'p',
  projects: [{ id: 'p', name: 'Settings search', path: project, color: '#3b82f6', archive: [], activeTabId: 't', tabs: [{
    id: 't', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] },
    cells: [{ id: 'search-cell', name: 'Shell', profileId: 'shell' }],
  }] }],
  profiles: [{ id: 'shell', name: 'Terminal', cli: 'shell', args: '', color: '#888888' }],
  snippets: [], presets: [],
  settings: { language: 'pl', fontSize: 13, shell: process.platform === 'darwin' ? 'zsh' : 'powershell', lastProfileId: 'shell', backgroundLoad: 'off' },
}));

let child = null;
let page = null;

const ok = (name) => console.log(`OK ${name}`);
function assert(cond, name) {
  if (!cond) throw new Error(`FAIL ${name}`);
  ok(name);
}

const FIELD = `document.querySelector(${js(`${tid('settings-search')} input`)})`;
const MARKED = '[data-search-match]';
const hit = (id) => `!!document.querySelector(${js(tid(`settings-hit-${id}`))})`;
/** Replaces the text of the search field with real text input. */
async function search(text) {
  await page.evaluate(`(() => { const el = ${FIELD}; if (!el) throw new Error('no search field'); el.focus(); el.select(); return true; })()`);
  await page.send('Input.insertText', { text });
  await waitFor(page, `${FIELD}.value === ${js(text)}`, 5000, `the query ${text}`);
}
async function enter() {
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

let failed = false;
try {
  const port = await freePort();
  child = launchApp({ dataDir, scratch, port });
  page = await connectPage(port, { timeoutMs: 60000 });
  await waitFor(page, 'window.__mc?.useStore?.getState?.().ready === true', 60000, 'renderer ready');
  await waitFor(page, `!!document.querySelector(${js(tid('titlebar-settings'))})`, 15000, 'the settings button');
  await page.evaluate(`document.querySelector(${js(tid('titlebar-settings'))}).click()`);
  await waitFor(page, `!!${FIELD}`, 15000, 'the settings page');

  await search('dzwiek');
  await waitFor(page, `!!document.querySelector(${js(tidStart('settings-hit-alerts.'))})`, 5000, 'a hit in the alerts section');
  ok('"dzwiek" finds rows of the alerts section');
  assert(await page.evaluate(`!document.querySelector('[data-search-hidden]')`), 'the old DOM filter is gone');

  await enter();
  await waitFor(page, `!!document.querySelector('[data-settings-row^="alerts."]${MARKED}')`, 5000, 'the opened row marked');
  ok('Enter opens the first hit and marks its row');
  await sleep(1700);
  assert(await page.evaluate(`!document.querySelector('${MARKED}')`), 'the mark is gone after 1.5 s');

  await search('przełączanie');
  await waitFor(page, hit('providers.switch-enabled'), 5000, 'the account switcher hit');
  await page.evaluate(`document.querySelector(${js(tid('settings-hit-providers.switch-enabled'))}).click()`);
  await waitFor(page, `document.activeElement?.id === 'settings-switch-enabled'`, 5000, 'the switcher control focused');
  ok('a click on a hit focuses the control of its row');

  await page.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 500, deviceScaleFactor: 1, mobile: false });
  await search('Godziny ciszy');
  await waitFor(page, hit('alerts.quiet-enabled'), 5000, 'the quiet hours hit');
  await page.evaluate(`document.querySelector(${js(tid('settings-hit-alerts.quiet-enabled'))}).click()`);
  await waitFor(page, `!!document.querySelector('[data-settings-row="alerts.quiet-enabled"]${MARKED}')`, 5000, 'the quiet hours row marked');
  assert(await page.evaluate('document.documentElement.scrollTop === 0 && document.documentElement.scrollHeight <= innerHeight'), 'a hit at 800x500 does not scroll the window');
  await page.send('Emulation.clearDeviceMetricsOverride');

  await search('paleta');
  await waitFor(page, hit('shortcuts.palette.open'), 5000, 'the palette shortcut hit');
  ok('"paleta" finds the shortcut of the command palette');

  await search('xyzzy');
  await waitFor(page, `/Nic nie znaleziono/.test(document.querySelector(${js(tid('settings-page'))}).textContent)`, 5000, 'the empty state');
  ok('a query without hits says so');
  console.log('verify-settings-search: all checks passed');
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
