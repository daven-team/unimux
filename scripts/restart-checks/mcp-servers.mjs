// Restart check of the user's MCP servers (scripts/verify-restart-existing-data.mjs, plan 09 AD-3.4). 1.2.8 has no such
// setting, so `prepare` adds one server to the copy of the seed. The first start lists it with its fields; the edit turns it
// off with its switch on the MCP servers page, and after a quit and a restart it is still there, off and otherwise the same.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { missingPaths } from '../restart-lib.mjs';
import { waitFor } from '../tauri-app.mjs';
import { tid } from '../testids.mjs';

const js = JSON.stringify;
const SERVER = {
  id: 'restart-mcp', name: 'restart-check', transport: 'stdio', command: 'unimux-restart-check-mcp', args: ['--stdio'],
  env: [{ name: 'RESTART_PLAIN', value: 'zażółć' }], secretEnv: ['RESTART_KEY'], enabled: true, scope: { profiles: ['claude'] },
};
const ROW = tid(`mcp-server-row-${SERVER.id}`);
const SWITCH = tid(`mcp-server-enable-${SERVER.id}`);

const fail = (message) => { throw new Error(message); };
const present = (selector) => `!!document.querySelector(${js(selector)})`;
const isOn = (value) => `document.querySelector(${js(SWITCH)})?.getAttribute('aria-checked') === ${js(String(value))}`;
async function click(page, selector) {
  await waitFor(page, present(selector), 15000, selector);
  await page.evaluate(`(document.querySelector(${js(selector)}).click(), true)`);
}

/** Runs `fn` on the page, opened through the rail's "..." menu, and goes back: the other checks need the grid. */
async function onPage(page, fn) {
  await click(page, tid('rail-more'));
  await click(page, tid('rail-more-mcpServers'));
  await waitFor(page, present(ROW), 30000, ROW);
  try {
    await fn();
  } finally {
    await page.evaluate('(window.__mc.useStore.getState().setUi({ railView: null }), true)');
    await waitFor(page, `!${present(tid('mcp-servers-page'))}`, 10000, 'the page closed');
  }
}

export function prepare({ dataDir }) {
  const file = join(dataDir, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.settings.mcpServers = [SERVER];
  writeFileSync(file, JSON.stringify(state));
}

export async function check(page, phase) {
  const want = { ...SERVER, enabled: phase === 'first' };
  const servers = await page.evaluate('window.mc.loadState().then((s) => s.settings.mcpServers ?? null)');
  const wrong = missingPaths([want], servers ?? []);
  if (servers?.length !== 1 || wrong.length) fail(`settings.mcpServers is ${js(servers)} (${wrong.join(', ')})`);
  await onPage(page, async () => {
    const shown = await page.evaluate(`document.querySelector(${js(ROW)}).textContent`);
    for (const text of [SERVER.name, 'stdio', 'Claude']) if (!shown.includes(text)) fail(`the row shows ${js(shown)}, without ${js(text)}`);
    if (!(await page.evaluate(isOn(want.enabled)))) fail(`the switch is not ${want.enabled ? 'on' : 'off'}`);
  });
}

export async function edit(page) {
  await onPage(page, async () => {
    await click(page, SWITCH);
    await waitFor(page, isOn(false), 10000, 'the server turned off');
    await waitFor(page, 'window.mc.loadState().then((s) => s.settings.mcpServers?.[0]?.enabled === false)', 10000, 'the switch saved');
  });
}
