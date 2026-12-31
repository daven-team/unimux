/** A message that waits in the queue of a chat becomes a thread of its own: a long task does not hold up the small one after it. */
import type { QueuedMessage } from '../../../shared/chatEvents';
import { tr } from '../i18n';
import { toast } from '../store';
import { chatFailure } from './chatCall';
import { failureText } from './chatErrors';
import { chatHost } from './chatHost';
import { getThread, noteThread } from './threadIndex';

/** Whether the thread has it, and so the queue does not need it any more. It runs as the chat does, and waits for a free session. */
export async function doInNewThread(threadId: string, { text, attachments }: QueuedMessage): Promise<boolean> {
  const from = getThread(threadId);
  if (!from) return false;
  const { agentRef, projectId, provider, permission, model, effort } = from;
  const failure = await chatFailure(async () => {
    const result = await chatHost().withFolderTrust(() => window.mc.chat.start({
      threadId: crypto.randomUUID(), agentRef, projectId, provider, permission, model: model ?? undefined, effort: effort ?? undefined,
      initialMessage: { text, attachments }, place: 'thread', whenFull: 'wait',
    }));
    if (result.ok) noteThread(result.thread);
    return result;
  });
  if (failure) toast(tr(failureText(failure)), 'error');
  return failure === null;
}
