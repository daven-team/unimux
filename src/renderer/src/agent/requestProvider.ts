/** Which provider gets a request for which the user chose no agent. */
import type { ProviderId } from '../../../shared/providers';
import { hasUnimuxTools } from './headerLogic';

/** The default provider (`settings.defaultProvider`), else the first of `providers`; only one whose agents have the unimux tools. */
export function requestProvider(providers: readonly ProviderId[], { defaultProvider = 'claude' }: { defaultProvider?: ProviderId }): ProviderId | undefined {
  const able = providers.filter(hasUnimuxTools);
  return able.includes(defaultProvider) ? defaultProvider : able[0];
}
