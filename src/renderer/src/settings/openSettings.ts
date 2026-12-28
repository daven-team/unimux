// Settings lie over the whole window (settings/SettingsScreen.tsx) while `ui.settingsActive` is on. Everything opens them and leaves
// them through here; the user closes them with their X, or by going somewhere else.
import type { ProviderId } from '../../../shared/providers';
import { settingsPlace, type OldSettingsSectionId, type SettingsSectionId } from '../../../shared/settingsPlaces';
import { setUi } from '../store';

/**
 * Shows Settings, with `section` open when there is one. `focus` is the DOM id of a control: it is scrolled into view and
 * focused; `row` is a row id of the section: that row is scrolled into view, marked for a moment and its control focused (with
 * `focus`, only scrolled to while that control is missing). `provider` opens the page of one provider in the `providers` section.
 * A section or a row that has moved is found by its old id too.
 */
export function openSettings(section?: SettingsSectionId | OldSettingsSectionId, opts?: { row?: string; focus?: string; provider?: ProviderId }): void {
  if (section === undefined) { setUi({ settingsActive: true }); return; }
  const place = settingsPlace(section, opts?.row);
  setUi({
    settingsActive: true,
    settingsSection: { ...place, ...(opts?.focus ? { focus: opts.focus } : {}), ...(opts?.provider ? { provider: opts.provider } : {}), seq: Date.now() },
  });
}

/** The X of Settings. */
export const closeSettings = (): void => setUi({ settingsActive: false });

/** How many things agents are showing right now. */
let shownByAgents = 0;

/** Something comes to the front that Settings would cover: they close for it, unless an agent shows it (`underSettings`). */
export function leaveSettings(): void {
  if (shownByAgents === 0) setUi({ settingsActive: false });
}

/** Runs what an agent asked for. What it opens waits under Settings: only the user closes them, maybe with something half typed in them. */
export async function underSettings<T>(run: () => Promise<T>): Promise<T> {
  shownByAgents++;
  try { return await run(); } finally { shownByAgents--; }
}
