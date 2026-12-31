/** What every place that shows a thread offers in its menu. */
import type { ChatThread } from '../../../shared/chat';
import { factsOfThread } from '../../../shared/chatList';
import { tr } from '../i18n';
import type { MenuItem } from '../ui/types';
import { requestConfirm } from '../ui/ConfirmDialog';
import { archiveThread } from './agentUi';
import { passOn } from './passOn';

/** Only what a thread of the user ended with goes to the main chat: the others tell it to whoever began them. */
export const passOnItems = (thread: ChatThread): MenuItem[] => {
  const { rest, needs } = factsOfThread(thread);
  const isDone = !needs && rest !== 'working' && !thread.waitsForPlace && thread.lastMessage?.from === 'agent';
  return thread.isMain || thread.channelId || !isDone ? []
    : [{ id: 'pass-on', label: tr('Przekaż do głównego czatu'), icon: 'chat', testId: 'thread-menu-pass-on', onSelect: () => void passOn(thread.id) }];
};

export const archiveItem = ({ id, archived }: ChatThread): MenuItem => ({
  id: 'archive', label: tr(archived ? 'Przywróć z archiwum' : 'Archiwizuj'), icon: 'archive', testId: 'thread-menu-archive',
  onSelect: () => void archiveThread(id, !archived),
});

export const removeItem = (thread: ChatThread): MenuItem => ({
  id: 'remove', label: tr('Usuń czat'), icon: 'trash', danger: true, testId: 'thread-menu-remove',
  // Its question comes with the code that removes agents, which imports the lists.
  onSelect: () => void import('../catalog/agentRemoval').then(({ removeChat }) => removeChat(thread, requestConfirm)),
});
