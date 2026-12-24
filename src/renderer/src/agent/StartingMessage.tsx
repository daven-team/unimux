import { useI18n } from '../i18n';
import { Spinner } from '../ui/Spinner';
import { useAgent } from './agentUi';
import { RowThread } from './cards/threadContext';
import { UserMessageRow } from './cards/UserMessageRow';
import { isStarting, useThread } from './threadIndex';
import { useThreadValue } from './threadStore';

function StartingNote({ agentRef, provider }: { agentRef: string; provider: string }) {
  const { tr } = useI18n();
  const { name } = useAgent(agentRef, provider);
  return (
    <div className="chat-starting__note" role="status" data-testid="chat-starting-note">
      <Spinner size={12} />
      {tr('Uruchamianie {name}…', { name })}
    </div>
  );
}

/** What stands below the messages while the session of the thread starts: the message that waits for it, and that it starts. */
export function StartingMessage({ threadId }: { threadId: string }) {
  const thread = useThread(threadId);
  const message = useThreadValue(threadId, (m) => m.starting);
  const starts = isStarting(thread);
  if (!message && !starts) return null;
  return (
    <div className="chat-starting" data-testid="chat-starting">
      {message && (
        <RowThread value={threadId}>
          <UserMessageRow entry={{ kind: 'user', id: message.id, turnId: null, text: message.text, attachments: message.attachments, at: message.createdAt }} />
        </RowThread>
      )}
      {thread && starts && <StartingNote agentRef={thread.agentRef} provider={thread.provider} />}
    </div>
  );
}
