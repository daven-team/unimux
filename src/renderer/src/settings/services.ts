// The parts of unimux that work outside its window, and whether this version has them. A row of Settings for a part that is not
// there would promise what does not happen, so it is neither shown nor found.
import type { FeatureFlags } from '../../../shared/features';

export type ServiceId = 'startWithSystem' | 'background' | 'keepAwake' | 'graphics' | 'island' | 'dock';

/** The change that brings a part turns it to true here, together with it: its row then shows, with the setting it writes. */
export const SERVICES_READY: Record<ServiceId, boolean> = {
  startWithSystem: false,
  background: false,
  keepAwake: false,
  graphics: false,
  island: false,
  dock: false,
};

/** Whether the row of a part is shown on this computer. */
export const serviceShown = (id: ServiceId, flags: FeatureFlags): boolean =>
  SERVICES_READY[id] && (flags.desk || (id !== 'island' && id !== 'dock'));
