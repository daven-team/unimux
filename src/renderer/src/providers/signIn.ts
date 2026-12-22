// Where the sign-in of a provider starts (1.3.0, plan 04): its detail page and the install window.
import type { MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import type { ProviderSignInMethod } from '../../../shared/providers.gen';
import { tr } from '../i18n';
import { setUi } from '../store';
import { openMenuAt } from '../ui';

/** Opens the sign-in window with a method, or with the choice of methods. */
export const openProviderSignIn = (provider: ProviderId, method?: number): void => setUi({ modal: { kind: 'providerSignIn', provider, ...(method === undefined ? {} : { method }) } });

export function signInMethodLabel({ kind }: ProviderSignInMethod): MessageKey {
  if (kind === 'apiKey') return 'Klucz API';
  return kind === 'acpAuthenticate' ? 'Logowanie w przeglądarce' : 'Logowanie w terminalu';
}

/** Starts the only sign-in method, or asks for one in a menu under `el`; Claude and Codex have their account window. */
export function startProviderSignIn(el: HTMLElement, provider: ProviderId, methods: readonly ProviderSignInMethod[]): void {
  if (provider === 'claude' || provider === 'codex') {
    setUi({ modal: { kind: 'auth', provider, target: { type: 'main' } } });
  } else if (methods.length === 1) {
    openProviderSignIn(provider, 0);
  } else {
    openMenuAt(el, methods.map((method, index) => ({
      id: String(index),
      label: tr(signInMethodLabel(method)),
      shortcut: method.command ?? undefined,
      testId: `provider-signin-method-${index}`,
      onSelect: () => openProviderSignIn(provider, index),
    })));
  }
}
