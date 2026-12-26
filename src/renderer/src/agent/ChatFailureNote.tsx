/** Why the last message of a composer did not go out; it stays until the next one or until it is closed. */
import type { ProviderId } from '../../../shared/providers';
import { errorText, useI18n } from '../i18n';
import { Problem } from '../ui/Problem';
import { failureText } from './chatErrors';
import { chatHost } from './chatHost';
import { changeContent, useComposerContent } from './composerContent';
import { toldRefusal } from './nextStep';
import { fixOf, useProviderFix } from './providerFix';
import { useThreadValue } from './threadStore';

/** `id`: the key of the composer (`composerContent.ts`). */
export function ChatFailureNote({ id, provider }: { id: string; provider: ProviderId | undefined }) {
  const { tr } = useI18n();
  const { failure, leaving } = useComposerContent(id);
  const close = (): void => changeContent(id, { failure: undefined });
  const fix = useProviderFix(fixOf(failure?.code), provider, { onSignedIn: close });
  // The last row of the chat says so already.
  const told = useThreadValue(id, toldRefusal);
  if (!failure || told !== null && fixOf(told) === fixOf(failure.code)) return null;
  const { code, message, key } = failure;
  // The other codes say it all; these two mean nothing without the service's own words.
  const detail = key === undefined && message && (code === 'failed' || code === 'refused') ? errorText(message) : null;
  // The small chat does not ask about a folder: the main window does, and sends the message then.
  const help = fix?.action ?? (code === 'folderUntrusted' ? chatHost().toMain?.(id, true) : undefined);
  return <Problem raw={detail} action={help && { ...help, loading: leaving !== undefined }} onDismiss={close} className="chat-failure" testId="chat-failure">{fix?.text ?? tr(failureText(failure))}</Problem>;
}
