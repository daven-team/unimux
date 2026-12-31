/** One thread, or the draft of one: its head, its notices and the conversation. */
import { useEffect, useRef } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { ConductorHeader } from '../routines/ConductorView';
import { GroupChat } from '../routines/GroupRequests';
import { WorktreeCard } from '../routines/WorktreeCard';
import { leaveGoneDetail } from '../shell/rightPanelStore';
import { useStore } from '../store';
import { startFromDraft, type DraftThread } from './agentUi';
import { ChatConversation } from './ChatConversation';
import { ChatHeader } from './ChatHeader';
import { chatHost } from './chatHost';
import { draftKey } from './composerContent';
import { focusComposer } from './focusComposer';
import { MediaViewerHost } from './MediaViewer';
import { TraceHost } from './trace/TraceHost';
import { isStarting } from './threadIndex';
import { useToastLift } from './toastLift';

/** One of the two is set. */
export function ChatView({ thread, draft }: { thread: ChatThread | null; draft: DraftThread | null }) {
  const shown = thread?.id ?? (draft && draftKey(draft));
  const projectPath = useStore((st) => st.s.projects.find((p) => p.id === thread?.projectId)?.path);

  const view = useRef<HTMLElement>(null);
  useEffect(() => {
    leaveGoneDetail();
    focusComposer();
  }, [shown]);
  useToastLift(view);
  const { TalkPlace } = chatHost();

  return (
    <section ref={view} className="chat-view" data-testid="chat-view" data-thread-id={thread?.id}>
      <ChatHeader thread={thread} draft={draft} />
      {thread?.channelId && <ConductorHeader thread={thread} />}
      {/* One that is on its way back works in it again. */}
      {thread?.archived && thread.worktree && !isStarting(thread) && projectPath && <WorktreeCard key={thread.id} thread={thread} projectPath={projectPath} />}
      {TalkPlace && shown && <TalkPlace id={shown} />}
      <GroupChat thread={thread}><ChatConversation thread={thread} draft={draft} onFirstSend={startFromDraft} /></GroupChat>
      <MediaViewerHost />
      <TraceHost />
    </section>
  );
}
