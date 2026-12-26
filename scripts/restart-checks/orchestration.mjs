// Restart check of the orchestration settings (scripts/verify-restart-existing-data.mjs, plan 10 OR-2.4 and OR-3.5): a 1.2.8
// seed has no `settings.memberWorktrees` (absent = on) and no `settings.routinesEnabled` (absent = off) and loads without them;
// an edit turns member worktrees off and the routines on, and after a quit and a restart both are still so.
import { waitFor } from '../tauri-app.mjs';

const saved = (page) => page.evaluate('window.mc.loadSnapshot().then((snap) => snap.state.settings)');

/** What the switch of a Settings row shows; 'no-row' while Settings is closed. */
async function switchChecked(page, rowId) {
  return page.evaluate(`(() => {
    const row = document.querySelector('[data-testid="settings-row-${rowId}"]');
    return row ? row.querySelector('[role="switch"]')?.getAttribute('aria-checked') ?? null : 'no-row';
  })()`);
}

export async function check(page, phase) {
  const s = await saved(page);
  if (phase === 'first') {
    if ('memberWorktrees' in s) throw new Error(`memberWorktrees should be absent, got ${JSON.stringify(s.memberWorktrees)}`);
    if ('routinesEnabled' in s) throw new Error(`routinesEnabled should be absent, got ${JSON.stringify(s.routinesEnabled)}`);
    return;
  }
  if (s.memberWorktrees !== false) throw new Error(`memberWorktrees ${JSON.stringify(s.memberWorktrees)} did not survive the restart`);
  const checked = await switchChecked(page, 'advanced.memberWorktrees');
  if (checked !== 'no-row' && checked !== 'false') throw new Error(`the Settings switch shows ${checked}`);
  if (s.routinesEnabled !== true) throw new Error(`routinesEnabled ${JSON.stringify(s.routinesEnabled)} did not survive the restart`);
  const routines = await switchChecked(page, 'advanced.routinesEnabled');
  if (routines !== 'no-row' && routines !== 'true') throw new Error(`the Settings switch of the routines shows ${routines}`);
}

export async function edit(page) {
  await page.evaluate(`(async () => {
    const snap = await window.mc.loadSnapshot();
    const base = snap.state;
    const next = { ...base, settings: { ...base.settings, memberWorktrees: false, routinesEnabled: true } };
    await window.mc.applyStateEdit({ id: crypto.randomUUID(), base, next });
  })()`);
  await waitFor(page, 'window.mc.loadSnapshot().then(({ state: { settings } }) => settings.memberWorktrees === false && settings.routinesEnabled === true)', 10000, 'the edit of the orchestration settings saved');
}
