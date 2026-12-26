/** What is said in a thread, or in the draft of one, what waits for the user and the composer: the chat without its head. */
import { useCallback } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { startFromDraft, type DraftThread } from './agentUi';
import { ChatRowView } from './cards/ChatRowView';
import { CompactChat } from './cards/threadContext';
import { ChatStart, FirstSendRequest } from './ChatWelcome';
import { Composer } from './Composer';
import { draftKey } from './composerContent';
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
  if (isEmpty && !thread.archived && !isStarting(thread)) {
    return (
      <>
        <ReadFailureNote threadId={threadId} />
        <ChatStart key={threadId} agentRef={thread.agentRef} provider={thread.provider} composerKey={threadId} />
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

/** One of `thread` and `draft` is set. `isCompact`: in a small window. */
export function ChatConversation({ thread, draft, isCompact = false }: { thread: ChatThread | null; draft: DraftThread | null; isCompact?: boolean }) {
  const threadId = thread?.id ?? null;
  return (
    <div className={isCompact ? 'chat-conversation chat-conversation--compact' : 'chat-conversation'}>
      {thread ? <CompactChat value={isCompact}><ThreadMessages thread={thread} /></CompactChat> : draft && <ChatStart key={draftKey(draft)} agentRef={draft.agentRef} provider={draft.provider} composerKey={draftKey(draft)} />}
      <Composer threadId={threadId} draft={draft} onFirstSend={(input, onOpen) => startFromDraft(draft!, input, onOpen)} />
    </div>
  );
}
