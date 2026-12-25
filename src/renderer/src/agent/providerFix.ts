/** What puts a provider right when it refuses: a sign-in, an update or its installation, in one sentence with one button. */
import { useEffect, useState } from 'react';
import type { ChatErrorCode } from '../../../shared/chat';
import type { FailKind } from '../../../shared/chatEvents';
import { providerDisplayName, providerSignInMethods, type ProviderId } from '../../../shared/providers';
import type { ProviderSignInMethod } from '../../../shared/providers.gen';
import { offerInstall } from '../actions';
import { useI18n } from '../i18n';
import { startProviderSignIn } from '../providers/signIn';
import { startProviderUpdate } from '../providers/updates';
import { openSettings } from '../settings/openSettings';
import { useStore } from '../store';
import type { Action } from '../ui/types';

export type Fix = 'signIn' | 'update' | 'install';

/** What helps against a failure of a turn or a refusal of the service; `null` when nothing of the provider does. */
export const fixOf = (why: FailKind | ChatErrorCode | undefined): Fix | null => {
  if (why === 'auth' || why === 'signedOut') return 'signIn';
  if (why === 'version' || why === 'versionBlocked' || why === 'versionTooOld') return 'update';
  return why === 'notInstalled' ? 'install' : null;
};

const isSignedIn = async (provider: ProviderId): Promise<boolean> =>
  (await window.mc.providers.list().catch(() => [])).some((view) => view.id === provider && view.signedIn === true);

/** Calls `then` when a sign-in of the provider worked, whoever began it. Answers how to stop. */
function onSignIn(provider: ProviderId, then: () => void): () => void {
  let isOver = false;
  const offs = [
    // It does not say whose login it was.
    window.mc.on('auth:state', ({ status }) => {
      if (status === 'success') void isSignedIn(provider).then((yes) => { if (yes && !isOver) then(); });
    }),
    window.mc.on('providers:signin', (state) => { if (state.provider === provider && state.phase === 'done') then(); }),
  ];
  return () => {
    isOver = true;
    for (const off of offs) off();
  };
}

/** Signs in, and calls `then` once when that worked. A sign-in the user gave up tells nothing, however they sign in later. */
function signInThen(el: HTMLElement, provider: ProviderId, methods: readonly ProviderSignInMethod[], then: () => void): void {
  startProviderSignIn(el, provider, methods, () => {
    let isDone = false;
    const stop = (): void => {
      off();
      unwatch();
    };
    const off = onSignIn(provider, () => {
      if (isDone) return;
      isDone = true;
      stop();
      then();
    });
    const unwatch = useStore.subscribe(({ ui }) => {
      if (!ui.modal) stop();
    });
  });
}

/**
 * The sentence and the button of a fix. `onSignedIn` runs once, after a sign-in that began with this button. `isTried`: the user
 * did something about it, so trying again may work.
 */
export function useProviderFix(fix: Fix | null, provider: ProviderId | undefined, onSignedIn: () => void): { text: string; action: Action; isTried: boolean } | null {
  const { tr } = useI18n();
  const [isTried, setTried] = useState(false);
  const customs = useStore((st) => st.s.settings.customProviders);
  const settings = useStore((st) => st.s.settings);
  useEffect(() => (fix === 'signIn' && provider ? onSignIn(provider, () => setTried(true)) : undefined), [fix, provider]);
  if (!fix || !provider) return null;
  const name = { provider: providerDisplayName(provider, settings) };
  const openPage = (): void => {
    setTried(true);
    openSettings('providers', { provider });
  };
  if (fix === 'signIn') {
    const methods = providerSignInMethods(provider, customs);
    return {
      text: tr('Zaloguj się do {provider}, żeby pisać dalej.', name),
      isTried,
      // A provider without a sign-in of ours has its settings page.
      action: { label: tr('Zaloguj się'), testId: 'chat-sign-in', onClick: (e) => (methods.length > 0 ? signInThen(e.currentTarget, provider, methods, onSignedIn) : openPage()) },
    };
  }
  if (fix === 'install') {
    return { text: tr('{provider} nie jest zainstalowany.', name), isTried, action: { label: tr('Zainstaluj'), testId: 'chat-provider-install', onClick: () => { setTried(true); offerInstall(provider); } } };
  }
  const updateIt = async (): Promise<void> => {
    const view = (await window.mc.providers.list().catch(() => [])).find(({ id }) => id === provider);
    // Its page says what holds the program, and how to update one that unimux cannot.
    if (!view?.updatable || await startProviderUpdate(provider, { from: view.version, to: view.latest }) === 'running') openPage();
    else setTried(true);
  };
  return { text: tr('Zaktualizuj {provider}, żeby pisać dalej.', name), isTried, action: { label: tr('Zaktualizuj'), testId: 'chat-provider-update', onClick: () => void updateIt() } };
}
