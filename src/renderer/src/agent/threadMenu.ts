/** What every place that shows a thread offers in its menu. */
import type { ChatThread } from '../../../shared/chat';
import { tr } from '../i18n';
import type { MenuItem } from '../ui/types';
import { archiveThread } from './agentUi';

export const archiveItem = ({ id, archived }: ChatThread): MenuItem => ({
  id: 'archive', label: tr(archived ? 'Przywróć z archiwum' : 'Archiwizuj'), icon: 'archive', testId: 'thread-menu-archive',
  onSelect: () => void archiveThread(id, !archived),
});
