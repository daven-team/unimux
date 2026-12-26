/**
 * Whether a provider that refused can work again: from the list of the providers, and from what changed since. The row that asks for
 * a sign-in outlives it: it stands in chats nobody looked at meanwhile, is drawn anew with every scroll and comes back after a restart.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ProviderId, ProviderView } from '../../../shared/providers';
import { onKeySaved } from '../providers/signIn';
import { useStore } from '../store';

export type Fix = 'signIn' | 'update' | 'install';
/** `maybe`: nobody knows, or the list says yes although the provider refused after the last change this window heard of. */
export type Ready = 'yes' | 'no' | 'maybe';

type Times = Readonly<Record<ProviderId, number>>;
interface Known {
  /** As last read (`AgentMain`). */
  views: Readonly<Record<ProviderId, ProviderView>>;
  /** When somebody signed in, and when the program came in another version. */
  signedIn: Times;
  changed: Times;
}

const useKnown = create<Known>(() => ({ views: {}, signedIn: {}, changed: {} }));

/** Since when this window hears of sign-ins. */
let since: number | null = null;
const listeners = new Set<(provider: ProviderId) => void>();

function noteSignIn(provider: ProviderId): void {
  useKnown.setState(({ signedIn }) => ({ signedIn: { ...signedIn, [provider]: Date.now() } }));
  for (const listener of [...listeners]) listener(provider);
}

function watch(): void {
  if (since !== null) return;
  since = Date.now();
  // It does not say whose login it was: that of the window which is open, else of either.
  window.mc.on('auth:state', ({ status }) => {
    if (status !== 'success') return;
    const { modal } = useStore.getState().ui;
    if (modal?.kind !== 'auth') for (const provider of ['claude', 'codex']) noteSignIn(provider);
    else if (modal.target.type === 'main') noteSignIn(modal.provider);
  });
  window.mc.on('providers:signin', ({ provider, phase }) => { if (phase === 'done') noteSignIn(provider); });
  onKeySaved(noteSignIn);
}

/** Tells of every sign-in that worked, as it ends: the list of the providers knows it only later. Answers how to stop. */
export function onSignIn(listener: (provider: ProviderId) => void): () => void {
  watch();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The providers as last read. */
export function noteProviders(views: readonly ProviderView[]): void {
  watch();
  const now = Date.now();
  useKnown.setState((known) => {
    const signedIn = { ...known.signedIn };
    const changed = { ...known.changed };
    for (const view of views) {
      const before = known.views[view.id];
      if (before && view.signedIn === true && before.signedIn !== true) signedIn[view.id] = now;
      if (before && (view.version !== before.version || before.status === 'notInstalled') && view.status !== 'notInstalled') changed[view.id] = now;
    }
    return { views: Object.fromEntries(views.map((view) => [view.id, view])), signedIn, changed };
  });
}

/** Whether what `fix` stands for is done for the provider, which refused `failedAt`. */
export function useReady(fix: Fix | null, provider: ProviderId | undefined, failedAt = Infinity): Ready {
  useEffect(watch, []);
  const view = useKnown((known) => (provider === undefined ? undefined : known.views[provider]));
  const at = useKnown((known) => (provider === undefined ? undefined : (fix === 'signIn' ? known.signedIn : known.changed)[provider]));
  if (!view || !fix) return 'maybe';
  const isDone = fix === 'signIn' ? view.signedIn : fix === 'update' ? view.agentReady : view.status !== 'notInstalled';
  if (!isDone) return isDone === false ? 'no' : 'maybe';
  // Of what was before this window the list is all there is to ask.
  return failedAt < (since ?? 0) || (at ?? -1) >= failedAt ? 'yes' : 'maybe';
}
