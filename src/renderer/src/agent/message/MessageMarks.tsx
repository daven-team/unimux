/** What the user put on a message: the pin and the reaction under it, and the line above the one the chat is unread from. */
import { useContext } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { IconButton } from '../../ui/IconButton';
import { CompactChat } from '../cards/threadContext';
import { useThread } from '../threadIndex';
import { changeMark, useThreadMarks } from './marks';
import { REACTION_LOOKS } from './reactions';
import './message.css';

interface MarksProps {
  threadId: string;
  itemId: string;
  /** The words of the user, which stand at the right. */
  isOwn: boolean;
}

function Marks({ threadId, itemId, isOwn }: MarksProps) {
  const { tr } = useI18n();
  const { [itemId]: mark } = useThreadMarks(threadId);
  if (!mark) return null;
  const { reaction, reactionTold, pinnedAt } = mark;
  const look = reaction && REACTION_LOOKS[reaction];
  return (
    <div className={isOwn ? 'chat-marks chat-marks--own' : 'chat-marks'} data-testid={`chat-marks-${itemId}`}>
      {look && (
        <IconButton
          icon={look.icon} size="sm" className="chat-marks__reaction" testId={`chat-reaction-${itemId}`}
          label={tr(reactionTold ? 'Twoja reakcja: {name}. Agent już o niej wie. Kliknij, aby ją cofnąć.' : 'Twoja reakcja: {name}. Agent dowie się o niej z Twoją następną wiadomością. Kliknij, aby ją cofnąć.', { name: tr(look.label) })}
          onClick={() => void changeMark(threadId, itemId, { reaction: null })}
        />
      )}
      {pinnedAt !== undefined && <span className="chat-marks__pin"><Icon name="pin" size={12} />{tr('Przypięta')}</span>}
    </div>
  );
}

/** The small chat has no room for them. */
export function MessageMarks(props: MarksProps) {
  return useContext(CompactChat) || !props.threadId ? null : <Marks {...props} />;
}

export function UnreadLine({ threadId, itemId }: { threadId: string; itemId: string }) {
  const { tr } = useI18n();
  if (useThread(threadId)?.unreadFrom !== itemId) return null;
  return <div className="chat-unread-line" role="separator" aria-label={tr('Nieprzeczytane od tego miejsca')} data-testid="chat-unread-line"><span>{tr('Nieprzeczytane od tego miejsca')}</span></div>;
}
