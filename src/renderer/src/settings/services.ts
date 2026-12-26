// The parts of unimux that work outside its window, and whether this version has them. A row of Settings for a part that is not
// there would promise what does not happen, so it is neither shown nor found.
import type { FeatureFlags } from '../../../shared/features';

export type ServiceId = 'startWithSystem' | 'background' | 'keepAwake' | 'graphics' | 'island' | 'dock';

/**
 * The change that brings a part turns it to true here, together with it: its row then shows, with the setting it writes, and the
 * menu of the icon next to the clock (background/tray.rs reads these lines) gets the switch of the island and of the dock. All
 * but `startWithSystem` write `behaviour:set` (`Behaviour` of shared/desk.ts). The start with the system is no part of it,
 * `desk.json` refuses it: its row, the battery beside `keepAwake` and the restart beside `graphics` use `window.mc.computer`
 * (`ComputerApi` of shared/computer.ts).
 */
export const SERVICES_READY: Record<ServiceId, boolean> = {
  startWithSystem: true,
  background: true,
  keepAwake: true,
  graphics: true,
  island: false,
  dock: false,
};

/** Whether the row of a part is shown on this computer. */
export const serviceShown = (id: ServiceId, flags: FeatureFlags): boolean =>
  SERVICES_READY[id] && (flags.desk || (id !== 'island' && id !== 'dock'));
