/** The requests of a thread that wait for the user, one card at a time above its composer: in view wherever the list is scrolled. */
import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { useI18n } from '../i18n';
import { IconButton } from '../ui/IconButton';
import { ApprovalCard } from './cards/ApprovalCard';
import { OpenQuestionCard, QuestionCard } from './cards/QuestionCard';
import { cardsMoved, focusNewCard, isTextField } from './cards/RequestCard';
import { CardPlace, RowThread } from './cards/threadContext';
import { shouldFocusApproval } from './approvalKeys';
import { composerField } from './composerField';
import { agentTransportOf } from './composerLogic';
import { batchWith, NO_BATCH, paged, placeOf, type Batch } from './pendingBatch';
import { draftFor, draftKey, hasChoices, isWritten } from './questionDraft';
import { noteShownCard } from './questionAnswer';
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

/** Whether the card has nothing to press but the button that skips it: its answer is written in the composer. */
function isOnlyWritten(threadId: string, { questions = [] }: PendingEntry): boolean {
  const first = questions[draftFor(draftKey(threadId, questions)).step];
  return first !== undefined && isWritten(first) && !hasChoices(first);
}

interface Shown {
  requests: readonly PendingEntry[];
  batch: Batch;
  /** The card before went away while the user wrote in it: the rest of that text is not for the next one. */
  cutOff: boolean;
}

/** What is on screen once `requests` wait. Read while the cards before still stand in the document. */
function shownWith(before: Shown, requests: readonly PendingEntry[]): Shown {
  const active = document.activeElement;
  const isInBox = active?.closest('.chat-pending') != null;
  const batch = batchWith(before.batch, requests.map((pending) => ({ id: idOf(pending), blocks: 'requestId' in pending })), isInBox);
  return { requests, batch, cutOff: batch.shown === before.batch.shown ? before.cutOff : isInBox && isTextField(active!) };
}

export function PendingApprovals({ threadId }: { threadId: string }): JSX.Element {
  // Another thread has a batch of its own.
  return <Pending key={threadId} threadId={threadId} />;
}

function Pending({ threadId }: { threadId: string }): JSX.Element {
  const { tr } = useI18n();
  const requests = usePendingApprovals(threadId);
  const thread = useThread(threadId);
  const cwd = thread?.cwd ?? '';
  const takesReason = thread !== undefined && agentTransportOf(thread.provider) === 'claude-stream-json';
  const box = useRef<HTMLDivElement>(null);
  /** The questions whose card went away with the focus in it. */
  const lostFocus = useRef<string | null>(null);
  const isPaging = useRef(false);
  const [state, setState] = useState<Shown>(() => shownWith({ requests: [], batch: NO_BATCH, cutOff: false }, requests));
  if (state.requests !== requests) setState(shownWith(state, requests));
  const { batch, cutOff } = state;
  const { shown } = batch;
  const place = placeOf(batch);
  const hasMore = batch.waiting.length > 1;
  const cardOnScreen = () => box.current?.querySelector<HTMLElement>('.chat-pending__card:not([hidden]) > .chat-request');

  useLayoutEffect(() => {
    cardsMoved(box.current!);
    noteShownCard(threadId, shown);
    return () => noteShownCard(threadId, null);
  }, [shown]);

  useEffect(() => {
    const card = cardOnScreen();
    // Nothing waits for the answer to an open question: it may stay for days and must not take what is written in the composer.
    const isWaitedFor = batch.waiting.some((w) => w.id === shown && w.blocks);
    if (!card || !isWaitedFor || cutOff || isFocusElsewhere()) return;
    // Agent mode stays mounted while it is hidden.
    if (!shouldFocusApproval({ visible: card.clientHeight > 0, composerText: composerField()?.value ?? '' })) return;
    const request = requests.find((pending) => idOf(pending) === shown)!;
    if (isOnlyWritten(threadId, request)) return composerField()?.focus();
    focusNewCard(card);
    // The button that refuses, when unimux itself asks about something that cannot be taken back.
    if ('requestId' in request && request.app?.cancelFirst) card.querySelector<HTMLElement>('[aria-keyshortcuts="Escape"]')?.focus();
  }, [shown]);

  // The open question that a request turned into takes the place and the focus of its card, unless another request comes first.
  useLayoutEffect(() => {
    const open = requests.find((pending) => !('requestId' in pending) && draftKey(threadId, pending.questions) === lostFocus.current);
    if (!open) return;
    const isNext = document.activeElement === document.body && !batch.waiting.some((w) => w.blocks);
    if (isNext && idOf(open) !== shown) {
      setState({ ...state, batch: { ...batch, shown: idOf(open) } });
      return;
    }
    lostFocus.current = null;
    if (isNext) focusNewCard(cardOnScreen()!);
  }, [requests, shown]);

  // The arrows go away with the last of the others, also from under the focus.
  useEffect(() => {
    if (hasMore || !isPaging.current) return;
    isPaging.current = false;
    if (shown !== null && document.activeElement === document.body) focusNewCard(cardOnScreen()!);
  }, [hasMore]);

  const page = (step: 1 | -1) => setState({ ...state, batch: paged(batch, step), cutOff: false });

  return (
    <div ref={box} className="chat-pending">
      {shown !== null && (
        <div className={place ? 'chat-pending__stack chat-pending__stack--many' : 'chat-pending__stack'}>
          <span className="sr-only" role="status">{place && tr('Prośba {n} z {total}', { ...place })}</span>
          {place && (
            <div className="chat-pending__pager" onFocus={() => { isPaging.current = true; }} onBlur={() => { isPaging.current = false; }}>
              {hasMore && <IconButton icon="chevron-left" size="sm" label={tr('Poprzednia prośba')} testId="approval-previous" onClick={() => page(-1)} />}
              <span className="chat-pending__place" aria-hidden="true" data-testid="approval-place">{tr('{n} z {total}', { ...place })}</span>
              {hasMore && <IconButton icon="chevron-right" size="sm" label={tr('Następna prośba')} testId="approval-next" onClick={() => page(1)} />}
            </div>
          )}
          <RowThread value={threadId}>
            <CardPlace value={place}>
              {/* The others stay mounted: what was typed, picked or unfolded in them is there when their turn comes. */}
              {requests.map((request) => (
                <div key={idOf(request)} className="chat-pending__card" hidden={idOf(request) !== shown}>
                  {!('requestId' in request) ? <OpenQuestionCard item={request} isShown={idOf(request) === shown} />
                    : request.kind === 'question' ? <QuestionCard request={request} cwd={cwd} isShown={idOf(request) === shown} lostFocus={lostFocus} />
                      : <ApprovalCard request={request} cwd={cwd} isShown={idOf(request) === shown} takesReason={takesReason} />}
                </div>
              ))}
            </CardPlace>
          </RowThread>
        </div>
      )}
    </div>
  );
}
