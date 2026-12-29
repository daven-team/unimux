/** Has the agent sum the chat up. The chat itself tells how it went; only what kept it from starting is said here. */
import { errorText } from '../../i18n';
import { toast } from '../../store';
import { chatError } from '../chatCall';

export async function compactChat(threadId: string): Promise<void> {
  const error = await chatError(() => window.mc.chat.compact(threadId));
  if (error !== null) toast(errorText(error), 'error');
}
