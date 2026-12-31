/** The pins and reactions of the chats this window shows, as the service has them. */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ChatMarks, MarkPatch, MessageMark } from '../../../../shared/chatMarks';
import { tr } from '../../i18n';
import { toast } from '../../store';
import { chatFailure } from '../chatCall';
import { failureText } from '../chatErrors';
import { chatWire } from '../wire';

type Marks = ChatMarks['items'];

const NONE: Marks = {};

const useMarks = create<Record<string, Marks>>(() => ({}));
const asked = new Set<string>();
let isListening = false;

const set = (threadId: string, items: Marks): void => useMarks.setState({ [threadId]: items });

async function load(threadId: string): Promise<void> {
  const known = useMarks.getState()[threadId];
  try {
    const { items } = await window.mc.chat.marks(threadId);
    // A change that came meanwhile is newer.
    if (useMarks.getState()[threadId] === known) set(threadId, items);
  } catch {
    // The next time the chat is shown asks again.
    asked.delete(threadId);
  }
}

function follow(threadId: string): void {
  if (!isListening) {
    isListening = true;
    window.mc.on('chat:marksChanged', ({ threadId: changed, marks }) => { if (asked.has(changed)) set(changed, marks.items); });
    window.mc.on('chat:messageDeleted', ({ threadId: changed, itemId }) => {
      const { [itemId]: gone, ...left } = useMarks.getState()[changed] ?? NONE;
      if (gone) set(changed, left);
    });
    // By then the agent knows of the reactions that waited for the message of the user.
    chatWire().onEvents((changed, events) => {
      const isWaiting = Object.values(useMarks.getState()[changed] ?? NONE).some(({ reaction, reactionTold }) => reaction && !reactionTold);
      if (isWaiting && events.some(({ type }) => type === 'turnEnded')) void load(changed);
    });
  }
  if (asked.has(threadId)) return;
  asked.add(threadId);
  void load(threadId);
}

/** The marks of a thread by the id of the message; the same object while nothing changed. */
export function useThreadMarks(threadId: string): Marks {
  useEffect(() => follow(threadId), [threadId]);
  return useMarks((all) => all[threadId] ?? NONE);
}

export const markOf = (threadId: string, itemId: string): MessageMark | undefined => useMarks.getState()[threadId]?.[itemId];

export async function changeMark(threadId: string, itemId: string, patch: MarkPatch): Promise<void> {
  const failure = await chatFailure(() => window.mc.chat.setMark(threadId, itemId, patch));
  if (failure) toast(tr(failureText(failure)), 'error');
}

/** The pinned messages in the order they stand in the chat. */
export const pinsOf = (marks: Marks): [itemId: string, mark: MessageMark][] =>
  Object.entries(marks).filter(([, mark]) => mark.pinnedAt !== undefined).sort(([, a], [, b]) => (a.said?.at ?? a.pinnedAt!) - (b.said?.at ?? b.pinnedAt!));
