/** A new thread with the agent of a chat, in the same project; for the main chat a new main chat, as it is the one and only. */
import type { ChatThread } from '../../../shared/chat';
import { tr } from '../i18n';
import { requestConfirm } from '../ui/ConfirmDialog';
import { chatHost } from './chatHost';
import { getThread } from './threadIndex';

/** What the button in the main chat and in a thread says. */
export const newChatLabel = (thread: Pick<ChatThread, 'isMain'> | undefined): string => tr(thread?.isMain ? 'Zacznij od nowa' : 'Nowy wątek');

/** Without a question: the user typed the command. */
export async function startNewChat(threadId: string): Promise<void> {
  const thread = getThread(threadId);
  if (!thread) return;
  if (thread.isMain && !thread.archived && await chatHost().archive?.(threadId) === false) return;
  chatHost().openDraft(thread.agentRef, thread.projectId);
}

/** Asks before the main chat goes away: the agent will know nothing of it. A thread takes nothing from anybody. */
export async function askNewChat(threadId: string): Promise<void> {
  const isWanted = !getThread(threadId)?.isMain || await requestConfirm({
    title: tr('Zacząć główny czat od nowa?'),
    message: tr('Obecna rozmowa trafi do archiwum. Agent nie będzie jej pamiętał.'),
    confirmLabel: tr('Zacznij od nowa'),
  });
  if (isWanted) await startNewChat(threadId);
}
