/** What every place that shows a thread offers in its menu. */
import type { ChatThread } from '../../../shared/chat';
import { tr } from '../i18n';
import type { MenuItem } from '../ui/types';
import { requestConfirm } from '../ui/ConfirmDialog';
import { archiveThread } from './agentUi';

export const archiveItem = ({ id, archived }: ChatThread): MenuItem => ({
  id: 'archive', label: tr(archived ? 'Przywróć z archiwum' : 'Archiwizuj'), icon: 'archive', testId: 'thread-menu-archive',
  onSelect: () => void archiveThread(id, !archived),
});

export const removeItem = (thread: ChatThread): MenuItem => ({
  id: 'remove', label: tr('Usuń czat'), icon: 'trash', danger: true, testId: 'thread-menu-remove',
  // Its question comes with the code that removes agents, which imports the lists.
  onSelect: () => void import('../catalog/agentRemoval').then(({ removeChat }) => removeChat(thread, requestConfirm)),
});
