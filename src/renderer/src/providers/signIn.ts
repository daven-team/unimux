// Where the sign-in of a provider starts (1.3.0, plan 04): its detail page and the install window.
import { needsTerminal } from '../../../shared/commandScreen';
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import type { ProviderSignInMethod } from '../../../shared/providers.gen';
import { tr } from '../i18n';
import { setUi } from '../store';
import { openMenuAt } from '../ui';

const keyListeners = new Set<(provider: ProviderId) => void>();

/** Tells of every API key that was saved or removed: no event of the app does. Answers how to stop. */
export function onKeySaved(listener: (provider: ProviderId) => void): () => void {
  keyListeners.add(listener);
  return () => { keyListeners.delete(listener); };
}

export const tellKeySaved = (provider: ProviderId): void => { for (const listener of [...keyListeners]) listener(provider); };

/** Opens the sign-in window with a method, or with the choice of methods. */
export const openProviderSignIn = (provider: ProviderId, method?: number): void => setUi({ modal: { kind: 'providerSignIn', provider, ...(method === undefined ? {} : { method }) } });

function methodLabel(method: ProviderSignInMethod): MessageKey {
  if (method.kind === 'apiKey') return 'Klucz API';
  if (method.kind === 'acpAuthenticate') return 'Logowanie w przeglądarce';
  if (needsTerminal(method)) return 'Logowanie w terminalu';
  return /\s--device/.test(method.command ?? '') ? 'Logowanie kodem w przeglądarce' : 'Logowanie w przeglądarce';
}

/**
 * The ways to sign in as they are offered: those without a command first (in the browser through ACP, then an API key).
 * `index`: the method in the registry; `command` only tells apart two ways of one name.
 */
export function signInChoices(methods: readonly ProviderSignInMethod[]): Array<{ index: number; label: MessageKey; command?: string }> {
  const rank = ({ kind }: ProviderSignInMethod) => (kind === 'acpAuthenticate' ? 0 : kind === 'apiKey' ? 1 : 2);
  const labels = methods.map(methodLabel);
  return methods
    .map((method, index) => ({ index, label: labels[index], command: labels.filter((label) => label === labels[index]).length > 1 ? method.command ?? undefined : undefined }))
    .sort((a, b) => rank(methods[a.index]) - rank(methods[b.index]));
}

/**
 * Starts the only sign-in method, or asks for one in a menu under `el`; Claude and Codex have their account window. `onOpen`: its
 * window is open. `hasKeyRow`: the page has a row of its own for the API key, so that is no choice here.
 */
export function startProviderSignIn(el: HTMLElement, provider: ProviderId, methods: readonly ProviderSignInMethod[], onOpen: () => void = () => {}, hasKeyRow = false): void {
  const choices = signInChoices(methods).filter(({ index }) => !hasKeyRow || methods[index].kind !== 'apiKey');
  if (provider === 'claude' || provider === 'codex') {
    setUi({ modal: { kind: 'auth', provider, target: { type: 'main' } } });
    onOpen();
  } else if (choices.length === 1) {
    openProviderSignIn(provider, choices[0].index);
    onOpen();
  } else {
    openMenuAt(el, choices.map(({ index, label, command }) => ({
      id: String(index),
      label: tr(label),
      shortcut: command,
      testId: `provider-signin-method-${index}`,
      onSelect: () => { openProviderSignIn(provider, index); onOpen(); },
    })));
  }
}
