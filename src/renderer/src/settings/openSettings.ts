// Opens Settings at a section, by its registry id (deep links of the limits panel, the alerts section and other views).
import type { ProviderId } from '../../../shared/providers';
import { setUi } from '../store';
import type { SettingsSectionId } from './registry';

/**
 * Brings Settings to the front with `section` open. `focus` is the DOM id of a control: it is scrolled into view and
 * focused; `row` is a row id of the section: that row is scrolled into view, marked for a moment and its control focused (with
 * `focus`, only scrolled to while that control is missing). `provider` opens the page of one provider in the `providers` section.
 */
export function openSettings(section: SettingsSectionId, opts?: { row?: string; focus?: string; provider?: ProviderId }): void {
  setUi({
    settingsTabOpen: true,
    settingsActive: true,
    settingsSection: { section, ...(opts?.row ? { row: opts.row } : {}), ...(opts?.focus ? { focus: opts.focus } : {}), ...(opts?.provider ? { provider: opts.provider } : {}), seq: Date.now() },
  });
}
