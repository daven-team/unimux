/** Why the last message of a composer did not go out; it stays until the next one or until it is closed. */
import type { ProviderId } from '../../../shared/providers';
import { errorText, useI18n } from '../i18n';
import { openSettings } from '../settings/openSettings';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { chatErrorText, needsProviderSettings } from './chatErrors';
import { changeContent, isDraftKey, useComposerContent } from './composerContent';

/** `id`: the key of the composer (`composerContent.ts`). */
export function ChatFailureNote({ id, provider }: { id: string; provider: ProviderId | undefined }) {
  const { tr } = useI18n();
  const { failure } = useComposerContent(id);
  if (!failure) return null;
  const { code, message } = failure;
  // A thread that cannot be made ran into the limit of open threads, one that exists into the limit of sessions.
  const title = code === 'capReached' && isDraftKey(id) ? 'Ten agent ma już 50 otwartych wątków. Zarchiwizuj niepotrzebne, żeby zacząć nowy.' : chatErrorText(code);
  // The other codes say it all; these two mean nothing without the service's own words.
  const detail = code === 'failed' || code === 'refused' ? message : undefined;
  return (
    <Callout
      tone="danger"
      title={tr(title)}
      testId="chat-failure"
      onDismiss={() => changeContent(id, { failure: undefined })}
      actions={provider !== undefined && needsProviderSettings(code)
        ? <Button size="sm" testId="chat-provider-settings" onClick={() => openSettings('providers', { provider })}>{tr('Otwórz ustawienia dostawcy')}</Button>
        : undefined}
    >
      {detail && errorText(detail)}
    </Callout>
  );
}
