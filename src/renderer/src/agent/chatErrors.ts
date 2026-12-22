/** What went wrong with a request to the chat service, in words. */
import { agentModeChatMessages } from '../../../shared/agentModeChatMessages';
import type { ChatErrorCode } from '../../../shared/chat';
import type { MessageKey } from '../../../shared/i18n';

const TEXTS: Record<ChatErrorCode, MessageKey> = {
  capReached: 'Osiągnięto limit aktywnych sesji',
  versionBlocked: 'Ta wersja dostawcy jest zablokowana',
  versionTooOld: 'Zaktualizuj dostawcę, żeby użyć trybu Agent',
  notInstalled: 'Dostawca nie jest zainstalowany',
  signedOut: 'Zaloguj się u dostawcy',
  ownedElsewhere: 'Ta rozmowa jest otwarta w terminalu',
  unknownThread: 'Nie znaleziono wątku',
  busy: 'Agent jest zajęty',
  refused: 'Odmówiono',
  processExited: 'Proces dostawcy się zakończył',
  failed: 'Coś poszło nie tak',
};

/** The text of a code; one of a newer version reads as a plain failure. */
export const chatErrorText = (code: ChatErrorCode): MessageKey => TEXTS[code] ?? TEXTS.failed;

/** Whether the user can put it right in the settings of the provider. */
export const needsProviderSettings = (code: ChatErrorCode): boolean =>
  code === 'signedOut' || code === 'notInstalled' || code === 'versionBlocked' || code === 'versionTooOld';

export interface ChatFailure {
  code: ChatErrorCode;
  /** The service's own words, not translated. */
  message?: string;
  /** The service's message key for this very failure. */
  key?: string;
}

const isKnown = (key: string | undefined): key is keyof typeof agentModeChatMessages => key !== undefined && Object.hasOwn(agentModeChatMessages, key);

/** Why the service says it failed, else the text of the code. */
export const failureText = ({ code, key }: ChatFailure): MessageKey => (isKnown(key) ? key : chatErrorText(code));

/** A failed request as an exception, for callers that hand the result on. */
export class ChatRequestError extends Error {
  constructor(readonly failure: ChatFailure) {
    super(failure.message ?? failure.code);
  }
}

/** The failure behind anything thrown. */
export function failureOf(e: unknown): ChatFailure {
  if (e instanceof ChatRequestError) return e.failure;
  return { code: 'failed', message: e instanceof Error ? e.message : String(e) };
}
