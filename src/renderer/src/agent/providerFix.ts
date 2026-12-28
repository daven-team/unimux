/** What puts a provider right when it refuses: a sign-in, an update or its installation, in one sentence with one button. */
import type { ChatErrorCode } from '../../../shared/chat';
import type { FailKind } from '../../../shared/chatEvents';
import type { MessageKey } from '../../../shared/i18n';
import { isFreeModelId, providerDisplayName, worksWithoutAccount, type ProviderId, type ProviderNameSource } from '../../../shared/providers';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import type { Action } from '../ui/types';
import { chatHost } from './chatHost';
import { useReady, type Fix } from './providerNews';

/** What helps against a failure of a turn or a refusal of the service; `null` when nothing of the provider does. */
export const fixOf = (why: FailKind | ChatErrorCode | undefined): Fix | null => {
  if (why === 'auth' || why === 'signedOut') return 'signIn';
  if (why === 'version' || why === 'versionBlocked' || why === 'versionTooOld') return 'update';
  return why === 'notInstalled' ? 'install' : null;
};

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
  /** The model of the chat, and what opens the choice of another one. */
  model?: { id: string | null; pick: () => void };
}

/**
 * The sentence and the buttons of a fix: what puts it right, and another try, which comes first once it is right (`useReady`) and not
 * at all while it is known to be of no use. A provider that works without an account asks for one only for the model that was chosen: a
 * free one helps as well as the sign-in, and once it is chosen the next try comes first.
 */
export function useProviderFix(fix: Fix | null, provider: ProviderId | undefined, { failedAt, onSignedIn, again, model }: FixProps): { text: string; action: Action; second?: Action } | null {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const ready = useReady(fix, provider, failedAt);
  if (!fix || !provider) return null;
  const name = { provider: providerDisplayName(provider, settings) };
  const run = (e: { currentTarget: HTMLElement }): void => chatHost().fixProvider(e.currentTarget, fix, provider, onSignedIn);
  const fixes: Record<Fix, { text: string; action: Action }> = {
    signIn: { text: tr('Zaloguj się do {provider}, żeby pisać dalej.', name), action: { label: tr('Zaloguj się'), testId: 'chat-sign-in', onClick: run } },
    install: { text: tr('{provider} nie jest zainstalowany.', name), action: { label: tr('Zainstaluj'), testId: 'chat-provider-install', onClick: run } },
    update: { text: tr('Zaktualizuj {provider}, żeby pisać dalej.', name), action: { label: tr('Zaktualizuj'), testId: 'chat-provider-update', onClick: run } },
  };
  const { text, action } = fixes[fix];
  if (fix === 'signIn' && ready !== 'yes' && worksWithoutAccount(provider)) {
    if (again && model && (model.id === null || isFreeModelId(model.id))) return { text: tr(TOLD.signIn, name), action: again, second: action };
    const other = model && { label: tr('Wybierz inny model'), testId: 'chat-free-model', onClick: model.pick };
    return { text: tr('Ten model wymaga konta w {provider}. Darmowe działają bez niego.', name), action, second: other ?? again };
  }
  if (!again || ready === 'no') return { text, action };
  return ready === 'yes' ? { text: tr(TOLD[fix], name), action: again, second: action } : { text, action, second: again };
}
