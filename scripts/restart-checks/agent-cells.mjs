// Restart check of the catalog agent of a cell (scripts/verify-restart-existing-data.mjs, plan 09 AD-1.5): two Claude cells of
// the seed get `agentRef: 'unimux:reviewer'` before the first start and keep it. The edit takes it off one of them with
// "Bez agenta" in the cell's menu; after a quit and a restart that cell has none and the other one still has it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../tauri-app.mjs';
import { tid } from '../testids.mjs';

const js = JSON.stringify;
export const AGENT = 'unimux:reviewer';
/** In the grid on screen: loses its agent. */
const DROPPED = '00000000-0000-4000-8000-000000000303';
/** In the other grid: keeps it. */
const KEPT = '00000000-0000-4000-8000-000000000305';

const fail = (message) => { throw new Error(message); };
const cellsOf = (state) => state.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells));
const click = async (page, testId) => {
  const selector = js(tid(testId));
  await waitFor(page, `!!document.querySelector(${selector})`, 15000, testId);
  await page.evaluate(`(document.querySelector(${selector}).click(), true)`);
};

export function prepare({ dataDir }) {
  const file = join(dataDir, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  for (const id of [DROPPED, KEPT]) {
    const cell = cellsOf(state).find((c) => c.id === id) ?? fail(`the seed has no cell ${id}`);
    cell.agentRef = AGENT;
  }
  writeFileSync(file, js(state));
  mkdirSync(join(dataDir, 'agents'), { recursive: true });
  writeFileSync(join(dataDir, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews diffs.\n---\nYou review changes.\n');
}

export async function check(page, phase) {
  const cells = cellsOf(await page.evaluate('window.mc.loadState()'));
  const want = { [DROPPED]: phase === 'first' ? AGENT : undefined, [KEPT]: AGENT };
  for (const [id, agentRef] of Object.entries(want)) {
    const cell = cells.find((c) => c.id === id) ?? fail(`the cell ${id} is gone`);
    if (cell.agentRef !== agentRef) fail(`the cell ${id} has the agent ${js(cell.agentRef)}, expected ${js(agentRef)}`);
  }
}

export async function edit(page) {
  await click(page, `cell-menu-${DROPPED}`);
  await click(page, 'cell-agent');
  await click(page, 'cell-agent-none');
  await waitFor(page, `window.mc.loadState().then((s) => s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells)).find((c) => c.id === ${js(DROPPED)}).agentRef === undefined)`, 10000, 'the cell saved without its agent');
}
