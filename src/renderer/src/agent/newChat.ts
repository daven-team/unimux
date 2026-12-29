/** A new chat with the agent of another one, in the same project. */
import { tr } from '../i18n';
import { requestConfirm } from '../ui/ConfirmDialog';
import { visibleText } from '../dashboard/scriptText';
import { nameOfAgent } from './agentDirectory';
import { chatHost } from './chatHost';
import { getThread } from './threadIndex';

/** Without a question: the user typed the command. */
export function startNewChat(threadId: string): void {
  const thread = getThread(threadId);
  if (thread) chatHost().openDraft(thread.agentRef, thread.projectId);
}

/** Asks first: the agent will know nothing of this chat. */
export async function askNewChat(threadId: string): Promise<void> {
  const thread = getThread(threadId);
  if (!thread) return;
  const isWanted = await requestConfirm({
    title: tr('Rozpocząć nowy czat z agentem {name}?', { name: visibleText(nameOfAgent(thread.agentRef)) }),
    message: tr('Ten czat zostaje na liście. Agent nie będzie go pamiętał.'),
    confirmLabel: tr('Rozpocznij'),
  });
  if (isWanted) startNewChat(threadId);
}
