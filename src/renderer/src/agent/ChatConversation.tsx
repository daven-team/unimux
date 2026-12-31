/** What is said in a thread, or in the draft of one, what waits for the user and the composer: the chat without its head. */
import { useCallback, type ReactNode } from 'react';
import type { ChatThread, UserInput } from '../../../shared/chat';
import { ChatRowView } from './cards/ChatRowView';
import { useLooseRequests } from './cards/LooseRequests';
import { CompactChat } from './cards/threadContext';
import { ChatStart, FirstSendRequest } from './ChatWelcome';
import { Composer } from './Composer';
import { draftKey, type DraftThread } from './composerContent';
import { MessageList } from './MessageList';
import { PendingApprovals } from './PendingApprovals';
import { ReadFailureNote } from './ReadFailureNote';
import { isStarting } from './threadIndex';
import { isBlank, type ChatRow } from './threadModel';
import { useThreadValue } from './threadStore';

function ThreadMessages({ thread }: { thread: ChatThread }) {
  const threadId = thread.id;
  const renderRow = useCallback((row: ChatRow) => <ChatRowView threadId={threadId} row={row} />, [threadId]);
  const isEmpty = useThreadValue(threadId, isBlank);
  // The group works on something that was asked in another chat.
  const hasRequests = useLooseRequests(threadId) !== '';
  if (isEmpty && !hasRequests && !thread.archived && !isStarting(thread)) {
    return (
      <>
        <ReadFailureNote threadId={threadId} />
        <ChatStart
          key={threadId} agentRef={thread.agentRef} provider={thread.provider} composerKey={threadId} projectId={thread.projectId}
          isMade={thread.spawn !== undefined || thread.automation !== undefined || thread.channelId !== undefined}
        />
      </>
    );
  }
  return (
    <>
      <ReadFailureNote threadId={threadId} />
      <MessageList threadId={threadId} renderRow={renderRow} />
      <PendingApprovals threadId={threadId} />
      <FirstSendRequest agentRef={thread.agentRef} provider={thread.provider} composerKey={threadId} hasMessage />
    </>
  );
}

interface ChatConversationProps {
  /** One of the two is set. */
  thread: ChatThread | null;
  draft: DraftThread | null;
  /** Starts the thread of the draft; `onOpen` hears once that it has the message (`startThread`). */
  onFirstSend(draft: DraftThread, input: UserInput, onOpen: (threadId: string) => void): Promise<string>;
  /** In a small window. */
  isCompact?: boolean;
  /** Only the field to write in: nothing says who the agent is or what to begin with. */
  isBare?: boolean;
  /** Stands in the place of the composer when nobody can write here. */
  closed?: ReactNode;
}

export function ChatConversation({ thread, draft, onFirstSend, isCompact = false, isBare = false, closed }: ChatConversationProps) {
  const threadId = thread?.id ?? null;
  return (
    <CompactChat value={isCompact}>
      <div className={isCompact ? 'chat-conversation chat-conversation--compact' : 'chat-conversation'}>
        {isBare ? null : thread ? <ThreadMessages thread={thread} /> : draft && <ChatStart key={draftKey(draft)} agentRef={draft.agentRef} provider={draft.provider} composerKey={draftKey(draft)} projectId={draft.projectId} />}
        {closed ?? <Composer threadId={threadId} draft={draft} onFirstSend={(input, onOpen) => onFirstSend(draft!, input, onOpen)} />}
      </div>
    </CompactChat>
  );
}
