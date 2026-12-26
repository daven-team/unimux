// Restart check of the pause of every refresh script (scripts/verify-restart-existing-data.mjs, plan 11 DB-2.5): the seed gets
// `settings.dashboardScriptsPaused: true` before the first start and keeps it; the edit resumes them from "..." of the
// Dashboard, and after a quit and a restart the setting is still gone (it is written only when true).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../tauri-app.mjs';
import { tid } from '../testids.mjs';

const js = JSON.stringify;

const saved = (page) => page.evaluate('window.mc.loadSnapshot().then((snap) => snap.state.settings.dashboardScriptsPaused ?? null)');
const present = (selector) => `!!document.querySelector(${js(selector)})`;
async function click(page, selector, label) {
  await waitFor(page, present(selector), 15000, label);
  await page.evaluate(`(document.querySelector(${js(selector)}).click(), true)`);
}

export function prepare({ dataDir }) {
  const file = join(dataDir, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.settings.dashboardScriptsPaused = true;
  writeFileSync(file, js(state));
}

export async function check(page, phase) {
  const want = phase === 'first' ? true : null;
  const paused = await saved(page);
  if (paused !== want) throw new Error(`settings.dashboardScriptsPaused is ${js(paused)}, expected ${js(want)}`);
}

export async function edit(page) {
  await page.evaluate("(window.__mc.useStore.getState().setUi({ railView: 'dashboard' }), true)");
  await click(page, tid('dashboard-more'), '"..." of the Dashboard');
  await click(page, tid('dashboard-resume-all'), 'the end of the pause');
  await waitFor(page, 'window.mc.loadSnapshot().then((snap) => snap.state.settings.dashboardScriptsPaused === undefined)', 10000, 'the pause saved as off');
  // The page closed again, so the next module finds the normal window.
  await page.evaluate('(window.__mc.useStore.getState().setUi({ railView: null }), true)');
  await waitFor(page, `!${present(tid('dashboard-view'))}`, 10000, 'the Dashboard closed');
}
