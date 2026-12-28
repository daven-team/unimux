// Restart check of the Agent mode settings (scripts/verify-restart-existing-data.mjs, plan 05 AG-1.3): a 1.2.8 seed has no
// `settings.agentMode` and loads without one (absent stays absent); an edit through the state port saves two changed limits,
// and after a quit and a restart both survive next to the untouched defaults.
import { waitFor } from '../tauri-app.mjs';

const js = JSON.stringify;
export const MAX_LIVE_SESSIONS = 3;
export const PER_DAY = 7;

/** The saved Agent mode settings with the two edited limits (the rest are the defaults of src/shared/chat.ts). */
const EDITED = {
  maxLiveSessions: MAX_LIVE_SESSIONS,
  idleStopMinutes: 10,
  approvalTimeoutMinutes: 30,
  defaultPermission: 'ask',
  permissionChosen: true,
  openThreads: [],
  archiveAfterDays: 14,
  caps: { perProject: 8, maxDepth: 2, perMinute: 6, perDay: PER_DAY },
};

const saved = (page) => page.evaluate('window.mc.loadSnapshot().then((snap) => snap.state.settings)');
const fail = (message) => { throw new Error(message); };

export async function check(page, phase) {
  const settings = await saved(page);
  if (phase === 'first') {
    if (settings.agentMode !== undefined) fail(`settings.agentMode is ${js(settings.agentMode)} after the 1.2.8 seed loaded`);
    return;
  }
  const a = settings.agentMode ?? fail('settings.agentMode is gone after the restart');
  if (a.maxLiveSessions !== MAX_LIVE_SESSIONS) fail(`agentMode.maxLiveSessions is ${js(a.maxLiveSessions)}`);
  if (a.caps?.perDay !== PER_DAY) fail(`agentMode.caps.perDay is ${js(a.caps?.perDay)}`);
  if (a.idleStopMinutes !== 10) fail(`agentMode.idleStopMinutes is ${js(a.idleStopMinutes)}`);
}

export async function edit(page) {
  await page.evaluate(`(async () => {
    const snap = await window.mc.loadSnapshot();
    const base = snap.state;
    const next = { ...base, settings: { ...base.settings, agentMode: ${js(EDITED)} } };
    await window.mc.applyStateEdit({ id: crypto.randomUUID(), base, next });
  })()`);
  await waitFor(
    page,
    `window.mc.loadSnapshot().then((snap) => snap.state.settings.agentMode?.maxLiveSessions === ${MAX_LIVE_SESSIONS} && snap.state.settings.agentMode?.caps?.perDay === ${PER_DAY})`,
    10000,
    'the agent mode edit saved',
  );
}
