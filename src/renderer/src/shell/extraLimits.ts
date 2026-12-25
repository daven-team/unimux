// Limits that Agent-mode sessions report for a provider (1.3.0, plan 03 SH-3): the `chat:limits` event feeds them in, the
// limit rings read them for the providers that have no account cards. Kept for this run only.
import { create } from 'zustand';
import type { ProviderId } from '../../../shared/providers';
import type { LimitWindow } from '../../../shared/usage';
import { featureOn } from '../features';

const useLimits = create<{ limits: Readonly<Record<ProviderId, LimitWindow[]>>; /** When they were heard, by provider. */ heardAt: Readonly<Record<ProviderId, number>> }>(() => ({ limits: {}, heardAt: {} }));

/** Replaces what is known about a provider's limit windows; an empty list forgets the provider. */
export function setProviderLimits(provider: ProviderId, windows: LimitWindow[]): void {
  useLimits.setState(({ limits, heardAt }) => {
    const { [provider]: _previous, ...rest } = limits;
    return { limits: windows.length ? { ...rest, [provider]: windows } : rest, heardAt: { ...heardAt, [provider]: Date.now() } };
  });
}

/** Boot: follows what the sessions report, from what they reported so far (a window that was loaded again). */
export async function initProviderLimits(): Promise<void> {
  window.mc.on('chat:limits', setProviderLimits);
  if (!featureOn('agentMode')) return;
  const known = await window.mc.chat.limits().catch(() => ({}));
  // What came as an event meanwhile is newer.
  useLimits.setState(({ limits }) => ({ limits: { ...known, ...limits } }));
}

/** When a session last told the limits of `provider`; 0 for those from before this window. */
export const useLimitsHeardAt = (provider: ProviderId): number => useLimits((s) => s.heardAt[provider] ?? 0);

export function useProviderLimits(): Readonly<Record<ProviderId, LimitWindow[]>> {
  return useLimits((s) => s.limits);
}
