/** What puts a provider right when it refuses: a sign-in, an update or its installation, in one sentence with one button. */
import type { ChatErrorCode } from '../../../shared/chat';
import type { FailKind } from '../../../shared/chatEvents';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName, providerSignInMethods, type ProviderId, type ProviderNameSource } from '../../../shared/providers';
import type { ProviderSignInMethod } from '../../../shared/providers.gen';
import { offerInstall } from '../actions';
import { useI18n } from '../i18n';
import { startProviderSignIn } from '../providers/signIn';
import { startProviderUpdate } from '../providers/updates';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import type { Action } from '../ui/types';
import { onSignIn, useReady, type Fix } from './providerReady';

/** What helps against a failure of a turn or a refusal of the service; `null` when nothing of the provider does. */
export const fixOf = (why: FailKind | ChatErrorCode | undefined): Fix | null => {
  if (why === 'auth' || why === 'signedOut') return 'signIn';
  if (why === 'version' || why === 'versionBlocked' || why === 'versionTooOld') return 'update';
  return why === 'notInstalled' ? 'install' : null;
};

/** Signs in, and calls `then` once when that worked, before the window closes. One the user gave up tells nothing, however they sign in later. */
function signInThen(el: HTMLElement, provider: ProviderId, methods: readonly ProviderSignInMethod[], then: () => void): void {
  startProviderSignIn(el, provider, methods, () => {
    const { modal } = useStore.getState().ui;
    const stop = (): void => {
      off();
      unwatch();
    };
    const off = onSignIn((signedIn) => {
      if (signedIn !== provider) return;
      stop();
      then();
    });
    const unwatch = useStore.subscribe(({ ui }) => { if (ui.modal !== modal) stop(); });
  });
}

/** What the last try asked for, once that is done or something else was said since: a text that orders nothing. */
const TOLD: Record<Fix, MessageKey> = {
  signIn: '{provider} poprosił o zalogowanie.', update: '{provider} wymagał aktualizacji.', install: '{provider} nie był zainstalowany.',
};

/** The sentence of a refusal that is history. */
export const toldText = (fix: Fix, provider: ProviderId, settings: ProviderNameSource, tr: ReturnType<typeof useI18n>['tr']): string => tr(TOLD[fix], { provider: providerDisplayName(provider, settings) });

interface FixProps {
  /** When the provider refused; without it nobody knows whether that is still so. */
  failedAt?: number;
  /** Runs once, after a sign-in that began with this button. */
  onSignedIn(): void;
  /** Another try, while the refusal is the last thing that happened. */
  again?: Action;
}

/**
 * The sentence and the buttons of a fix: what puts it right, and another try, which comes first once it is right (`useReady`) and not
 * at all while it is known to be of no use.
 */
export function useProviderFix(fix: Fix | null, provider: ProviderId | undefined, { failedAt, onSignedIn, again }: FixProps): { text: string; action: Action; second?: Action } | null {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const ready = useReady(fix, provider, failedAt);
  if (!fix || !provider) return null;
  const name = { provider: providerDisplayName(provider, settings) };
  const openPage = (): void => openSettings('providers', { provider });
  const updateIt = async (): Promise<void> => {
    const view = (await window.mc.providers.list().catch(() => [])).find(({ id }) => id === provider);
    // Its page says what holds the program, and how to update one that unimux cannot.
    if (!view?.updatable || await startProviderUpdate(provider, { from: view.version, to: view.latest }) === 'running') openPage();
  };
  const methods = providerSignInMethods(provider, settings.customProviders);
  const fixes: Record<Fix, { text: string; action: Action }> = {
    signIn: {
      text: tr('Zaloguj się do {provider}, żeby pisać dalej.', name),
      // A provider without a sign-in of ours has its settings page.
      action: { label: tr('Zaloguj się'), testId: 'chat-sign-in', onClick: (e) => (methods.length > 0 ? signInThen(e.currentTarget, provider, methods, onSignedIn) : openPage()) },
    },
    install: { text: tr('{provider} nie jest zainstalowany.', name), action: { label: tr('Zainstaluj'), testId: 'chat-provider-install', onClick: () => offerInstall(provider) } },
    update: { text: tr('Zaktualizuj {provider}, żeby pisać dalej.', name), action: { label: tr('Zaktualizuj'), testId: 'chat-provider-update', onClick: () => void updateIt() } },
  };
  const { text, action } = fixes[fix];
  if (!again || ready === 'no') return { text, action };
  return ready === 'yes' ? { text: tr(TOLD[fix], name), action: again, second: action } : { text, action, second: again };
}
