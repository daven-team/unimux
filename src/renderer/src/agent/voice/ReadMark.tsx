/** On the message that is read aloud: that it is, and a way to stop it there. */
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { stopReadAloud, useReading, type ReadMessage } from './readAloud';

export function ReadMark({ threadId, itemId }: ReadMessage) {
  const { tr } = useI18n();
  const isRead = useReading(({ message }) => message?.itemId === itemId && message.threadId === threadId);
  if (!isRead) return null;
  return (
    <span className="chat-row__read" data-testid={`chat-row-reading-${itemId}`}>
      <Icon name="volume" size={14} />
      <IconButton icon="stop" label={tr('Przestań czytać')} size="sm" testId={`chat-row-read-stop-${itemId}`} onClick={() => void stopReadAloud()} />
    </span>
  );
}
