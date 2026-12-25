/** Which providers can run a chat now, and what stands in the way of the others. */
import { create } from 'zustand';
import type { ChatErrorCode } from '../../../shared/chat';
import type { ProviderId, ProviderView } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';

/** The providers as last read in Agent mode, `null` before. */
const useViews = create<{ views: readonly ProviderView[] | null }>(() => ({ views: null }));

export const noteProviderViews = (views: readonly ProviderView[]): void => useViews.setState({ views });
export const useProviderViews = (): readonly ProviderView[] | null => useViews((s) => s.views);
export const useProviderView = (provider: ProviderId | null): ProviderView | undefined => useViews((s) => s.views?.find((v) => v.id === provider));
export const providerView = (provider: ProviderId): ProviderView | undefined => useViews.getState().views?.find((v) => v.id === provider);

/**
 * Why no chat can start with a provider, `null` when one can. `agentReady` tells of the version alone, never of the sign-in. As
 * long as the version is not known the service decides: it waits for the search and has the words for what it finds.
 */
export function whyNotReady({ status, version, agentReady, signedIn }: ProviderView): Extract<ChatErrorCode, 'notInstalled' | 'versionTooOld' | 'signedOut'> | null {
  if (status === 'notInstalled') return 'notInstalled';
  if (version !== undefined && !agentReady) return 'versionTooOld';
  return signedIn === false ? 'signedOut' : null;
}

/** Those a chat can run on, turned on by the user, in the order of the registry. */
export const chatProviders = (views: readonly ProviderView[]): ProviderView[] =>
  PROVIDER_REGISTRY.flatMap(({ id, agentTransport }) => (agentTransport ? views.find((v) => v.id === id && v.enabled) ?? [] : []));
