// Opens Settings at a section, by its registry id (deep links of the limits panel, the palette and other views).
import type { ProviderId } from '../../../shared/providers';
import { settingsPlace, type OldSettingsSectionId, type SettingsSectionId } from '../../../shared/settingsPlaces';
import { setUi } from '../store';

/**
 * Brings Settings to the front with `section` open. `focus` is the DOM id of a control: it is scrolled into view and
 * focused; `row` is a row id of the section: that row is scrolled into view, marked for a moment and its control focused (with
 * `focus`, only scrolled to while that control is missing). `provider` opens the page of one provider in the `providers` section.
 * A section or a row that has moved is found by its old id too.
 */
export function openSettings(section: SettingsSectionId | OldSettingsSectionId, opts?: { row?: string; focus?: string; provider?: ProviderId }): void {
  const place = settingsPlace(section, opts?.row);
  setUi({
    settingsTabOpen: true,
    settingsActive: true,
    settingsSection: { ...place, ...(opts?.focus ? { focus: opts.focus } : {}), ...(opts?.provider ? { provider: opts.provider } : {}), seq: Date.now() },
  });
}
