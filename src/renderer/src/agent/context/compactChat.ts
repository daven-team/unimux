/** Has the agent sum the chat up. The chat itself tells how it went; only what kept it from starting is said here. */
import { errorText, tr } from '../../i18n';
import { toast } from '../../store';
import { chatFailure } from '../chatCall';
import { failureText } from '../chatErrors';
import { chatHost } from '../chatHost';

export async function compactChat(threadId: string): Promise<void> {
  // An agent that sleeps starts for it, and it starts only in a folder the user trusts.
  const failure = await chatFailure(() => chatHost().withFolderTrust(() => window.mc.chat.compact(threadId)));
  if (!failure) return;
  const { code, key, message } = failure;
  // These two codes mean nothing without the words of the service.
  const reason = key === undefined && message && (code === 'failed' || code === 'refused') ? errorText(message) : null;
  toast(reason === null ? tr(failureText(failure)) : tr('Nie udało się skompaktować rozmowy: {reason}', { reason }), 'error');
}
