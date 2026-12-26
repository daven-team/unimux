import { machineTextOf } from '../../../shared/machineText';
import { AutomaticRow } from './cards/AutomaticRow';
import { RowThread } from './cards/threadContext';
import { UserMessageRow } from './cards/UserMessageRow';
import { useThreadValue } from './threadStore';

/** The message that waits for the session of the thread to start. */
export function StartingMessage({ threadId }: { threadId: string }) {
  const message = useThreadValue(threadId, (m) => m.starting);
  if (!message) return null;
  const MessageRow = machineTextOf(message.text) ? AutomaticRow : UserMessageRow;
  return (
    <div className="chat-starting" data-testid="chat-starting">
      <RowThread value={threadId}>
        <MessageRow entry={{ kind: 'user', id: message.id, turnId: null, text: message.text, attachments: message.attachments, at: message.createdAt }} />
      </RowThread>
    </div>
  );
}
