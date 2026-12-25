/** One thread, or the draft of one: its head, its messages, what waits for the user and the composer. */
import { useCallback, useEffect, useRef } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { ConductorHeader } from '../routines/ConductorView';
import { WorktreeCard } from '../routines/WorktreeCard';
import { useStore } from '../store';
import { AgentModeNotice } from './AgentModeNotice';
import { startFromDraft, type DraftThread } from './agentUi';
import { ChatRowView } from './cards/ChatRowView';
import { ChatHeader } from './ChatHeader';
import { ChatWelcome } from './ChatWelcome';
import { Composer } from './Composer';
import { draftKey } from './composerContent';
import { focusComposer } from './focusComposer';
import { MediaViewerHost } from './MediaViewer';
import { MessageList } from './MessageList';
import { PendingApprovals } from './PendingApprovals';
import { ReadFailureNote } from './ReadFailureNote';
import { isStarting } from './threadIndex';
import { isBlank, type ChatRow } from './threadModel';
import { useThreadValue } from './threadStore';
import { useToastLift } from './toastLift';

function ThreadMessages({ thread }: { thread: ChatThread }) {
  const threadId = thread.id;
  const renderRow = useCallback((row: ChatRow) => <ChatRowView threadId={threadId} row={row} />, [threadId]);
  const isEmpty = useThreadValue(threadId, isBlank);
  if (isEmpty && !thread.archived && !isStarting(thread)) {
    return (
      <>
        <ReadFailureNote threadId={threadId} />
        <div className="chat-view__blank"><ChatWelcome key={threadId} agentRef={thread.agentRef} provider={thread.provider} composerKey={threadId} /></div>
      </>
    );
  }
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

  const view = useRef<HTMLElement>(null);
  useEffect(focusComposer, [shown]);
  useToastLift(view);

  return (
    <section ref={view} className="chat-view" data-testid="chat-view">
      <ChatHeader thread={thread} draft={draft} />
      {thread?.channelId && <ConductorHeader thread={thread} />}
      {/* One that is on its way back works in it again. */}
      {thread?.archived && thread.worktree && !isStarting(thread) && projectPath && <WorktreeCard key={thread.id} thread={thread} projectPath={projectPath} />}
      {thread && <AgentModeNotice thread={thread} />}
      {thread ? <ThreadMessages thread={thread} /> : <div className="chat-view__blank">{draft && <ChatWelcome key={shown} agentRef={draft.agentRef} composerKey={draftKey(draft)} />}</div>}
      <Composer threadId={threadId} draft={draft} onFirstSend={(input, onOpen) => startFromDraft(draft!, input, onOpen)} />
      <MediaViewerHost />
    </section>
  );
}
