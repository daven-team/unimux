/** The words beside a picture or a file that unimux took away; nothing while it is there. */
import { useI18n } from '../i18n';
import { useMediaRemoval } from './removedMedia';

export function MediaRemovedNote({ threadId, mediaId }: { threadId: string; mediaId: string }) {
  const { tr } = useI18n();
  const removal = useMediaRemoval(threadId, mediaId);
  if (removal === null) return null;
  return <span className="chat-media-removed" data-testid="chat-media-removed">{tr(removal === 'user' ? 'Usunięto z czatu' : 'Usunięto, aby zwolnić miejsce')}</span>;
}
