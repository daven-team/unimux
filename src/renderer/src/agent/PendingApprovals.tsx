/** The requests of a thread that wait for the user, above its composer: they stay in view wherever the list is scrolled. */
import { useEffect, useRef, type JSX } from 'react';
import { ApprovalCard } from './cards/ApprovalCard';
import { OpenQuestionCard, QuestionCard } from './cards/QuestionCard';
import { RowThread } from './cards/threadContext';
import { shouldFocusApproval } from './approvalKeys';
import { composerField } from './composerField';
import { agentTransportOf } from './composerLogic';
import { useThread } from './threadIndex';
import { usePendingApprovals, type PendingEntry } from './threadStore';
import './cards/cards.css';
import './cards/requests.css';

/** Whether a menu, a list, a button, another card or any other element but the composer holds the focus: its next Enter must stay its own. */
function isFocusElsewhere(): boolean {
  const active = document.activeElement;
  return active !== null && active !== document.body && active !== composerField();
}

const idOf = (pending: PendingEntry): string => ('requestId' in pending ? pending.requestId : pending.id);

export function PendingApprovals({ threadId }: { threadId: string }): JSX.Element {
  const requests = usePendingApprovals(threadId);
  const thread = useThread(threadId);
  const cwd = thread?.cwd ?? '';
  const takesReason = thread !== undefined && agentTransportOf(thread.provider) === 'claude-stream-json';
  const box = useRef<HTMLDivElement>(null);
  const first = requests[0] && idOf(requests[0]);

  useEffect(() => {
    const card = box.current?.querySelector<HTMLElement>('.chat-request');
    if (!card || isFocusElsewhere()) return;
    // Agent mode stays mounted while it is hidden.
    if (shouldFocusApproval({ visible: card.clientHeight > 0, composerText: composerField()?.value ?? '' })) card.focus();
  }, [first]);

  return (
    <div ref={box} className="chat-pending">
      <RowThread value={threadId}>
        {requests.map((request) => {
          if (!('requestId' in request)) return <OpenQuestionCard key={request.id} item={request} />;
          return request.kind === 'question'
            ? <QuestionCard key={request.requestId} request={request} cwd={cwd} />
            : <ApprovalCard key={request.requestId} request={request} cwd={cwd} takesReason={takesReason} />;
        })}
      </RowThread>
    </div>
  );
}
