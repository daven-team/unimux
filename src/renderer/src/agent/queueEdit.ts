/** The queued message the user edits in each chat, with its new text: it is still there after a look at another chat. The quotes
 *  it starts with stand above the field; they can only be taken away. */
import { create } from 'zustand';
import type { QueuedMessage } from '../../../shared/chatEvents';
import { belowQuotes, splitQuotes, withQuotes } from './quotes';

export interface QueueEdit {
  item: QueuedMessage;
  /** The quotes as they stand in the message. */
  head: string;
  /** What is written below them. */
  words: string;
}

export function editOf(item: QueuedMessage): QueueEdit {
  const { head, text } = splitQuotes(item.text, item.attachments.length > 0);
  return { item, head, words: text };
}

/** The message with what the edit changed. */
export const editedText = ({ head, words }: QueueEdit): string => belowQuotes(head, words);

export const quotesOfEdit = ({ head }: QueueEdit): readonly string[] => splitQuotes(head, true).quotes;

export const withoutQuote = (edit: QueueEdit, index: number): QueueEdit =>
  ({ ...edit, head: withQuotes(quotesOfEdit(edit).filter((_, i) => i !== index), '') });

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
  if (editedText(edit) !== edit.item.text) return true;
  setQueueEdit(threadId, null);
  return false;
}
