// Restart check of what the Agent mode chat keeps in settings (scripts/verify-restart-existing-data.mjs, plan 06 AG-6.9): a
// 1.2.8 seed has no `settings.agentModeNoticeSeen` and loads without one (absent stays absent); the edit accepts the Claude
// notice and opens two thread tabs, and both survive a quit and a restart.
import { waitFor } from '../tauri-app.mjs';

const js = JSON.stringify;
/** Threads the index does not know: a tab is a setting and is never dropped for that. */
export const OPEN_THREADS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

const saved = (page) => page.evaluate('window.mc.loadSnapshot().then((snap) => snap.state.settings)');
const fail = (message) => { throw new Error(message); };

export async function check(page, phase) {
  const settings = await saved(page);
  if (phase === 'first') {
    if ('agentModeNoticeSeen' in settings) fail(`settings.agentModeNoticeSeen is ${js(settings.agentModeNoticeSeen)} after the 1.2.8 seed loaded`);
    return;
  }
  if (settings.agentModeNoticeSeen !== true) fail(`settings.agentModeNoticeSeen is ${js(settings.agentModeNoticeSeen)}`);
  if (js(settings.agentMode?.openThreads) !== js(OPEN_THREADS)) fail(`agentMode.openThreads is ${js(settings.agentMode?.openThreads)}`);
}

export async function edit(page) {
  // agent-mode.mjs edits the same settings before this one, past the store: its limits must be in it first.
  const { agentMode } = await saved(page);
  if (agentMode) await waitFor(page, `window.__mc.useStore.getState().s.settings.agentMode?.maxLiveSessions === ${agentMode.maxLiveSessions}`, 10000, 'the agent mode settings in the store');
  await page.evaluate(`window.__mc.useStore.getState().update((s) => ({
    ...s,
    settings: { ...s.settings, agentModeNoticeSeen: true, agentMode: { ...s.settings.agentMode, openThreads: ${js(OPEN_THREADS)} } },
  }))`);
  await waitFor(
    page,
    `window.mc.loadSnapshot().then(({ state: { settings } }) => settings.agentModeNoticeSeen === true && settings.agentMode?.openThreads?.length === ${OPEN_THREADS.length})`,
    10000,
    'the notice and the thread tabs saved',
  );
}
