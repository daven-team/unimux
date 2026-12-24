/** The requests of a thread that wait for the user, above its composer: they stay in view wherever the list is scrolled. */
import { useEffect, useLayoutEffect, useRef, type JSX } from 'react';
import { ApprovalCard } from './cards/ApprovalCard';
import { OpenQuestionCard, QuestionCard } from './cards/QuestionCard';
import { cardsMoved, focusNewCard } from './cards/RequestCard';
import { RowThread } from './cards/threadContext';
import { shouldFocusApproval } from './approvalKeys';
import { composerField } from './composerField';
import { agentTransportOf } from './composerLogic';
import { draftKey } from './questionDraft';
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
  /** The questions whose card went away with the focus in it. */
  const lostFocus = useRef<string | null>(null);
  const cardAt = (at: number) => box.current?.querySelectorAll<HTMLElement>('.chat-request')[at];
  // Nothing waits for the answer to an open question: it may stay for days and must not take what is written in the composer.
  const waiting = requests.findIndex((pending) => 'requestId' in pending);
  const first = waiting < 0 ? undefined : idOf(requests[waiting]);

  useLayoutEffect(() => cardsMoved(box.current!), [requests.map(idOf).join(' ')]);

  useEffect(() => {
    const card = cardAt(waiting);
    if (!card || isFocusElsewhere()) return;
    // Agent mode stays mounted while it is hidden.
    if (shouldFocusApproval({ visible: card.clientHeight > 0, composerText: composerField()?.value ?? '' })) focusNewCard(card);
  }, [first]);

  // The open question that a request turned into keeps the focus of its card.
  useEffect(() => {
    const at = requests.findIndex((pending) => !('requestId' in pending) && draftKey(threadId, pending.questions) === lostFocus.current);
    if (at < 0 || document.activeElement !== document.body) return;
    lostFocus.current = null;
    cardAt(at)?.focus();
  }, [requests]);

  return (
    <div ref={box} className="chat-pending">
      <RowThread value={threadId}>
        {requests.map((request) => {
          if (!('requestId' in request)) return <OpenQuestionCard key={request.id} item={request} />;
          return request.kind === 'question'
            ? <QuestionCard key={request.requestId} request={request} cwd={cwd} lostFocus={lostFocus} />
            : <ApprovalCard key={request.requestId} request={request} cwd={cwd} takesReason={takesReason} />;
        })}
      </RowThread>
    </div>
  );
}
