/** What the menu of a message offers besides copying it and answering to it. */
import { REACTIONS } from '../../../../shared/chatMarks';
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import { tr as say } from '../../i18n';
import { toast } from '../../store';
import { requestConfirm } from '../../ui/ConfirmDialog';
import type { MenuItem } from '../../ui/types';
import { chatFailure } from '../chatCall';
import { failureText } from '../chatErrors';
import { chatHost } from '../chatHost';
import { hasSteps, type Entry } from '../threadModel';
import { openTrace } from '../trace/traceStore';
import { isTurnOpen, setTurnOpen } from '../turnFolds';
import { canReadAloud, readAloud, readingNow, stopReadAloud } from '../voice/readAloud';
import { chatWire } from '../wire';
import { changeMark, markOf } from './marks';
import { REACTION_LOOKS } from './reactions';

export type Tr = (key: MessageKey, params?: MessageParams) => string;

export interface Message { threadId: string; itemId: string; entry: Entry }

/** Whether it was done; the user hears why not. */
async function tell(call: () => ReturnType<typeof window.mc.chat.markUnread>): Promise<boolean> {
  const failure = await chatFailure(call);
  if (failure) toast(say(failureText(failure)), 'error');
  return !failure;
}

/** The window takes the message away once the service says it is gone (`chat:messageDeleted`). */
async function deleteMessage(threadId: string, itemId: string): Promise<void> {
  const isSure = await requestConfirm({
    title: say('Usunąć wiadomość?'),
    message: say('Zniknie z unimux. Agent nadal może ją pamiętać.'),
    confirmLabel: say('Usuń'),
    tone: 'danger',
  });
  if (!isSure || !await tell(() => window.mc.chat.deleteMessage(threadId, itemId))) return;
  // The voice has the text of its own and would go on.
  const now = readingNow();
  if (now?.threadId === threadId && now.itemId === itemId) void stopReadAloud();
}

/** Whether nothing was said after it, so a branch from here has the whole chat. */
function isLast(threadId: string, itemId: string): boolean {
  const { order, entries, hasNewer } = chatWire().store(threadId).get();
  return !hasNewer && !order.slice(order.indexOf(itemId) + 1).some((key) => {
    const entry = entries.get(key);
    return entry?.kind === 'user' || entry?.kind === 'item' && entry.item.kind === 'agentMessage';
  });
}

function reactionItem({ threadId, itemId }: Message, tr: Tr): MenuItem {
  const now = markOf(threadId, itemId)?.reaction;
  return {
    id: 'react', label: tr('Reaguj'), icon: 'react', testId: `chat-row-react-${itemId}`,
    submenu: REACTIONS.map((reaction) => ({
      id: reaction, label: tr(REACTION_LOOKS[reaction].label), icon: REACTION_LOOKS[reaction].icon, testId: `chat-react-${reaction}`,
      // A tick would stand in the place of the picture.
      description: reaction === now ? tr('Twoja reakcja. Wybierz ją, aby cofnąć.') : undefined,
      onSelect: () => void changeMark(threadId, itemId, { reaction: reaction === now ? null : reaction }),
    })),
  };
}

/** What is there about the answer of an agent, not about the words of the user. */
function answerItems({ threadId, itemId, entry }: Message, tr: Tr): MenuItem[] {
  if (entry.kind !== 'item') return [];
  const { turnId } = entry.item;
  const isOpen = isTurnOpen(turnId);
  return [
    ...(canReadAloud() ? [{ id: 'read', label: tr('Czytaj na głos'), icon: 'volume' as const, testId: `chat-row-read-${itemId}`, onSelect: () => void readAloud(threadId, itemId) }] : []),
    ...(hasSteps(chatWire().store(threadId).get(), turnId) ? [{ id: 'steps', label: tr(isOpen ? 'Ukryj kroki' : 'Pokaż kroki'), icon: 'checklist' as const, testId: `chat-row-steps-${itemId}`, onSelect: () => setTurnOpen(turnId, !isOpen) }] : []),
    { id: 'trace', label: tr('Przebieg'), icon: 'trace', testId: `chat-row-trace-${itemId}`, onSelect: () => openTrace(threadId, turnId) },
  ];
}

export function messageItems(message: Message, tr: Tr): MenuItem[] {
  const { threadId, itemId } = message;
  const isPinned = markOf(threadId, itemId)?.pinnedAt !== undefined;
  const isAtWork = chatWire().store(threadId).get().working;
  return [
    reactionItem(message, tr),
    { separator: true },
    ...answerItems(message, tr),
    ...(message.entry.kind === 'item' ? [{ separator: true } as const] : []),
    { id: 'pin', label: tr(isPinned ? 'Odepnij' : 'Przypnij'), icon: isPinned ? 'unpin' : 'pin', testId: `chat-row-pin-${itemId}`, onSelect: () => void changeMark(threadId, itemId, { pinned: !isPinned }) },
    {
      id: 'branch', label: tr('Rozgałęź od tego miejsca'), icon: 'branch', testId: `chat-row-branch-${itemId}`,
      description: isLast(threadId, itemId) ? undefined : tr('Agent dostanie skrót rozmowy'),
      onSelect: () => void chatHost().branchThread(threadId, itemId),
    },
    { id: 'unread', label: tr('Oznacz jako nieprzeczytane'), icon: 'circle-dot', testId: `chat-row-unread-${itemId}`, onSelect: () => void tell(() => window.mc.chat.markUnread(threadId, itemId)) },
    { separator: true },
    {
      id: 'delete', label: tr('Usuń'), icon: 'trash', danger: true, testId: `chat-row-delete-${itemId}`,
      disabled: isAtWork, description: isAtWork ? tr('Gdy agent skończy') : undefined,
      onSelect: () => void deleteMessage(threadId, itemId),
    },
  ];
}
