/** The queued message the user edits in each chat, with its new text: it is still there after a look at another chat. */
import { create } from 'zustand';
import type { QueuedMessage } from '../../../shared/chatEvents';

export interface QueueEdit {
  item: QueuedMessage;
  text: string;
}

const useEdits = create<Readonly<Record<string, QueueEdit>>>(() => ({}));

export const useQueueEdit = (threadId: string): QueueEdit | null => useEdits((all) => all[threadId] ?? null);

/** `null`: the edit is over. */
export function setQueueEdit(threadId: string, edit: QueueEdit | null): void {
  useEdits.setState(({ [threadId]: _, ...others }) => (edit ? { ...others, [threadId]: edit } : others), true);
}

/** Leaves the chat: whether its edit of the message `id` has a new text and stays. One without is over. */
export function keepQueueEdit(threadId: string, id: string): boolean {
  const edit = useEdits.getState()[threadId];
  if (edit?.item.id !== id) return false;
  if (edit.text !== edit.item.text) return true;
  setQueueEdit(threadId, null);
  return false;
}
