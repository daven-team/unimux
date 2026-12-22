// Restart check of the orchestration settings (scripts/verify-restart-existing-data.mjs, plan 10 OR-2.4): a 1.2.8 seed has no
// `settings.memberWorktrees` and loads without one (absent = on); an edit turns member worktrees off, and after a quit and a
// restart the setting is still off.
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
    return;
  }
  if (s.memberWorktrees !== false) throw new Error(`memberWorktrees ${JSON.stringify(s.memberWorktrees)} did not survive the restart`);
  const checked = await switchChecked(page, 'agents.memberWorktrees');
  if (checked !== 'no-row' && checked !== 'false') throw new Error(`the Settings switch shows ${checked}`);
}

export async function edit(page) {
  await page.evaluate(`(async () => {
    const snap = await window.mc.loadSnapshot();
    const base = snap.state;
    const next = { ...base, settings: { ...base.settings, memberWorktrees: false } };
    await window.mc.applyStateEdit({ id: crypto.randomUUID(), base, next });
  })()`);
  await waitFor(page, 'window.mc.loadSnapshot().then((snap) => snap.state.settings.memberWorktrees === false)', 10000, 'the member worktrees edit saved');
}
