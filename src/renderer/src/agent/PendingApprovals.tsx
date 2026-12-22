/** The requests of a thread that wait for the user, above its composer: they stay in view wherever the list is scrolled. */
import { useEffect, useRef, type JSX } from 'react';
import { ApprovalCard } from './cards/ApprovalCard';
import { QuestionCard } from './cards/QuestionCard';
import { shouldFocusApproval } from './approvalKeys';
import { composerField } from './composerField';
import { useThread } from './threadIndex';
import { usePendingApprovals } from './threadStore';
import './cards/cards.css';
import './cards/requests.css';

/** Whether the user works in a field or a dialog that is not the composer. */
function isBusyElsewhere(): boolean {
  const active = document.activeElement;
  return active !== composerField() && !!active?.closest('input, textarea, select, [contenteditable], [aria-modal="true"]');
}

export function PendingApprovals({ threadId }: { threadId: string }): JSX.Element {
  const requests = usePendingApprovals(threadId);
  const cwd = useThread(threadId)?.cwd ?? '';
  const box = useRef<HTMLDivElement>(null);
  const first = requests[0]?.requestId;

  useEffect(() => {
    const card = box.current?.querySelector<HTMLElement>('.chat-request');
    if (!card || isBusyElsewhere()) return;
    // Agent mode stays mounted while it is hidden.
    if (shouldFocusApproval({ visible: card.clientHeight > 0, composerText: composerField()?.value ?? '' })) card.focus();
  }, [first]);

  return (
    <div ref={box} className="chat-pending">
      {requests.map((request) => (request.kind === 'question'
        ? <QuestionCard key={request.requestId} request={request} cwd={cwd} />
        : <ApprovalCard key={request.requestId} request={request} cwd={cwd} />))}
    </div>
  );
}
