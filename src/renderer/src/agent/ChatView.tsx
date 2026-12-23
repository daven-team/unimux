/** One thread, or the draft of one: its head, its messages, what waits for the user and the composer. */
import { useCallback, useEffect } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { ConductorHeader } from '../routines/ConductorView';
import { WorktreeCard } from '../routines/WorktreeCard';
import { useStore } from '../store';
import { hasModalLayer } from '../ui/layers';
import { AgentModeNotice } from './AgentModeNotice';
import { startFromDraft, type DraftThread } from './agentUi';
import { ChatRowView } from './cards/ChatRowView';
import { ChatHeader } from './ChatHeader';
import { Composer } from './Composer';
import { draftKey } from './composerContent';
import { composerField } from './composerField';
import { MessageList } from './MessageList';
import { PendingApprovals } from './PendingApprovals';
import { ReadFailureNote } from './ReadFailureNote';
import type { ChatRow } from './threadModel';

function ThreadMessages({ threadId }: { threadId: string }) {
  const renderRow = useCallback((row: ChatRow) => <ChatRowView threadId={threadId} row={row} />, [threadId]);
  return (
    <>
      <ReadFailureNote threadId={threadId} />
      <MessageList threadId={threadId} renderRow={renderRow} />
      <PendingApprovals threadId={threadId} />
    </>
  );
}

/** One of the two is set. */
export function ChatView({ thread, draft }: { thread: ChatThread | null; draft: DraftThread | null }) {
  const threadId = thread?.id ?? null;
  const shown = threadId ?? (draft && draftKey(draft));
  const projectPath = useStore((st) => st.s.projects.find((p) => p.id === thread?.projectId)?.path);

  // Whoever opened a chat writes next, unless a request in it took the focus or the user is typing somewhere else, also in
  // the code editor of a dialog that stays open over it.
  useEffect(() => {
    if (!hasModalLayer() && !document.activeElement?.closest('.chat-request, input, textarea')) composerField()?.focus();
  }, [shown]);

  return (
    <section className="chat-view" data-testid="chat-view">
      <ChatHeader thread={thread} draft={draft} />
      {thread?.channelId && <ConductorHeader thread={thread} />}
      {thread?.archived && thread.worktree && projectPath && <WorktreeCard key={thread.id} thread={thread} projectPath={projectPath} />}
      {thread && <AgentModeNotice thread={thread} />}
      {threadId === null ? <div className="chat-view__blank" /> : <ThreadMessages threadId={threadId} />}
      <Composer threadId={threadId} draft={draft} onFirstSend={(input, onOpen) => startFromDraft(draft!, input, onOpen)} />
    </section>
  );
}
