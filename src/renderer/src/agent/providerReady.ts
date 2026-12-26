/** Which providers can run a chat now, and what stands in the way of the others. */
import { create } from 'zustand';
import type { ChatErrorCode } from '../../../shared/chat';
import { isCustomOrEndpointKey, type ProviderId, type ProviderView } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { getS, getUi } from '../store';

/** The providers as last read in Agent mode, `null` before. */
const useViews = create<{ views: readonly ProviderView[] | null }>(() => ({ views: null }));

/** How long a sign-in that went well counts more than the list, which says "signed out" until the limits of the account were read again. */
const SIGNED_IN_MS = 60_000;
const signIns = new Map<ProviderId, number>();

/** `views` with the sign-ins that went well a moment ago, until the list says the same. */
export const withSignIns = (views: readonly ProviderView[]): readonly ProviderView[] => views.map((view) => {
  if (view.signedIn) signIns.delete(view.id);
  const isFresh = view.signedIn === false && Date.now() - (signIns.get(view.id) ?? -Infinity) < SIGNED_IN_MS;
  return isFresh ? { ...view, signedIn: true } : view;
});

let isFollowing = false;
function followSignIns(): void {
  if (isFollowing) return;
  isFollowing = true;
  window.mc.on('auth:state', ({ status }) => {
    // The answer does not say whose sign-in it is; its window does, and stays open a moment longer.
    const { modal } = getUi();
    if (status !== 'success' || modal?.kind !== 'auth' || modal.target.type !== 'main') return;
    const { provider } = modal;
    signIns.set(provider, Date.now());
    useViews.setState(({ views }) => ({ views: views && views.map((view) => (view.id === provider ? { ...view, signedIn: true } : view)) }));
  });
}

export function noteProviderViews(views: readonly ProviderView[]): void {
  followSignIns();
  useViews.setState({ views: withSignIns(views) });
}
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

/** A command of the user that is only for the terminal has no chat; an endpoint always has one. */
const isOwnForChat = (id: ProviderId): boolean => isCustomOrEndpointKey(id) && getS().settings.customProviders?.find((own) => own.id === id)?.mode !== 'cli';

/** Whether a chat can run on it at all. */
export const hasChat = (id: ProviderId): boolean => isOwnForChat(id) || PROVIDER_REGISTRY.some((d) => d.id === id && d.agentTransport !== null);

/** Those a chat can run on, turned on by the user: in the order of the registry, the user's own ones after them. */
export const chatProviders = (views: readonly ProviderView[]): ProviderView[] => [
  ...PROVIDER_REGISTRY.flatMap(({ id, agentTransport }) => (agentTransport ? views.find((v) => v.id === id && v.enabled) ?? [] : [])),
  ...views.filter(({ id, enabled }) => enabled && isOwnForChat(id)),
];

/** The provider of an agent nobody chose a model for: the default one, else the first that can work now, else the default again. */
export function usualProvider(views: readonly ProviderView[], usual: ProviderId = 'claude'): ProviderId {
  const able = chatProviders(views).filter((view) => whyNotReady(view) === null).map(({ id }) => id);
  return able.includes(usual) ? usual : able[0] ?? usual;
}
