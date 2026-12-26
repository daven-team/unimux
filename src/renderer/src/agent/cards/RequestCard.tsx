/** The frame of a request that waits for the user: its title, its keys and the way its answer goes out. */
import { useContext, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { ApprovalDecision, ChatResult } from '../../../../shared/chat';
import type { ApprovalOption, ApprovalRequest } from '../../../../shared/chatEvents';
import type { MessageKey } from '../../../../shared/i18n';
import { visibleText } from '../../dashboard/scriptText';
import { errorText, tr as say, useI18n } from '../../i18n';
import { toast } from '../../store';
import { Button } from '../../ui/Button';
import { approvalKeyAction, defaultAllow, defaultDeny } from '../approvalKeys';
import { chatFailure } from '../chatCall';
import { failureText, type ChatFailure } from '../chatErrors';
import { composerField } from '../composerField';
import { noteAnswer } from '../questionAnswer';
import { CardPlace, useRowThread } from './threadContext';

export interface RequestProps {
  request: ApprovalRequest;
  /** The folder of the thread; empty while it is not known. */
  cwd: string;
}

/** Why an answer did not go out. The service's own words only where its code says nothing. */
function reasonOf(failure: ChatFailure): string {
  const isVague = failure.code === 'failed' || failure.code === 'refused';
  return isVague && !failure.key && failure.message ? errorText(failure.message) : say(failureText(failure));
}

/** Sends an answer to the service, true when it went out; its card stays until the service says it is settled. */
export function useSendAnswer(): { sending: boolean; send: (call: () => Promise<ChatResult<object>>) => Promise<boolean> } {
  const [sending, setSending] = useState(false);
  const threadId = useRowThread();
  async function send(call: () => Promise<ChatResult<object>>): Promise<boolean> {
    if (sending) return false;
    const card = document.activeElement?.closest<HTMLElement>('.chat-request');
    // Its buttons are about to be disabled and would lose the focus.
    card?.focus();
    setSending(true);
    const takeBack = noteAnswer(threadId);
    const failure = await chatFailure(call);
    setSending(false);
    if (failure !== null) {
      takeBack();
      toast(say('Nie udało się przekazać odpowiedzi agentowi: {error}', { error: reasonOf(failure) }), 'error');
      return false;
    }
    // Back to writing, unless the next request or the user took the focus meanwhile.
    const active = document.activeElement;
    if (card && (active === card || active === document.body)) composerField()?.focus();
    return true;
  }
  return { sending, send };
}

/** Sends the answer to a request. */
export function useRespond(requestId: string): { sending: boolean; respond: (decision: ApprovalDecision) => Promise<boolean> } {
  const { sending, send } = useSendAnswer();
  return { sending, respond: (decision) => send(() => window.mc.chat.respond(requestId, decision)) };
}

const TEXT_INPUT = 'input:not([type="radio"], [type="checkbox"])';
export const isTextField = (el: Element): boolean => el.matches(`textarea, ${TEXT_INPUT}`);

/** Two clicks or two presses of a key within this time are one action: the second one is not about what came up between them. */
export const TWICE_MS = 500;

const cameUp = new WeakMap<Element, number>();

/** Gives the focus to a card the user did not go to. A key that answers was right then meant for what had the focus before. */
export function focusNewCard(card: HTMLElement): void {
  cameUp.set(card, performance.now());
  card.focus();
}

/** Notes that another card is on screen in the box of the requests: its buttons stand where those of the one before stood. */
export function cardsMoved(box: HTMLElement): void {
  cameUp.set(box, performance.now());
}

let heldUntil = -Infinity;

/** No click and no key answers a request for `ms`: the window of the chat has just come up under the hands of the user. */
export function holdAnswers(ms: number): void {
  heldUntil = performance.now() + ms;
}

export const isAnswerHeld = (): boolean => performance.now() < heldUntil;

const isJustUp = (el: Element | null): boolean => isAnswerHeld() || el !== null && performance.now() - (cameUp.get(el) ?? -Infinity) < TWICE_MS;

const ANSWER_KEY = /^(Enter|Escape)$/;

interface RequestCardProps {
  request: Pick<ApprovalRequest, 'requestId' | 'options'>;
  /** The question itself, whole: it is what the user answers. */
  title: string;
  /** The element with what else is asked, read out with the title. */
  describedBy?: string;
  /** Who asks, when it is not the agent of the chat, in small letters above the title. */
  from?: string;
  /** Enter on the card itself answers nothing: only its buttons allow. */
  isCareful?: boolean;
  /** Answers with an option picked by its key. */
  onPick: (optionId: string) => void;
  /** The keys of the card itself, before the common ones; true when it took the key. `isNew`: the card came up a moment ago, so a
   *  key that would answer was meant for the one before. */
  onKey?: (e: KeyboardEvent, card: HTMLElement, isNew: boolean) => boolean;
  children: ReactNode;
}

export function RequestCard({ request: { requestId, options }, title, describedBy, from, isCareful = false, onPick, onKey, children }: RequestCardProps) {
  const { tr } = useI18n();
  const place = useContext(CardPlace);
  const ref = useRef<HTMLDivElement>(null);

  /** This card came up a moment ago: a click or a key right then belongs to the one before, which the user saw. */
  const isNew = (): boolean => isJustUp(ref.current) || isJustUp(ref.current!.closest('.chat-pending'));

  function onKeyDown(e: KeyboardEvent): void {
    const card = ref.current!;
    const target = e.target as Element;
    // A held Enter would go on by itself: it sends the form and clicks the button that has the focus. In a reason it is a new line.
    // A held Escape stays here too: its first press left a field or answered the card before.
    const isHeld = e.repeat && (e.key === 'Escape' || e.key === 'Enter' && !target.matches('textarea'));
    const isOther = e.key !== 'Enter' && (e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey || isTextField(target));
    if (isHeld || ANSWER_KEY.test(e.key) && !isOther && isNew()) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey && e.key.length > 1) return;
    if (!e.nativeEvent.isComposing && onKey?.(e, card, isNew())) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (isTextField(target)) {
      // The first Escape only leaves the field: what was typed is not thrown away by accident.
      if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      card.focus();
      return;
    }
    // Enter on a button or a choice is its own.
    if (e.key === 'Enter' && target.closest('button, input, a')) return;
    const picked = approvalKeyAction({ key: e.key, focusInCard: true, composing: e.nativeEvent.isComposing }, options);
    if (picked && !(isCareful && e.key === 'Enter')) {
      e.preventDefault();
      e.stopPropagation();
      onPick(picked.optionId);
    } else if (target === card && e.key.length === 1 && e.key !== ' ') {
      // The user writes and did not notice the card took the focus: the text goes where text belongs, and Enter after it too.
      (card.querySelector<HTMLElement>(TEXT_INPUT) ?? composerField())?.focus();
    }
  }

  function onClickCapture(e: MouseEvent): void {
    if (!(e.target as Element).closest('.chat-request__options, .chat-question__choices') || !isNew()) return;
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div ref={ref} className="chat-request" role="group" aria-label={place ? `${title}, ${tr('{n} z {total}', { ...place })}` : title} aria-describedby={describedBy} tabIndex={0} data-testid={`approval-card-${requestId}`} onKeyDown={onKeyDown} onClickCapture={onClickCapture}>
      {from && <div className="chat-request__from">{from}</div>}
      <div className="chat-request__title" role="alert">{title}</div>
      {children}
    </div>
  );
}

interface OptionButtonProps {
  option: ApprovalOption;
  /** All options of the request: the keys pick among them. */
  options: readonly ApprovalOption[];
  label?: MessageKey;
  /** Enter allows nothing on this card (`RequestCard`). */
  isCareful?: boolean;
  disabled: boolean;
  onPick: (optionId: string) => void;
}

/** Our adapters send a message key, others the words of their agent, which show as they are. */
export function useOptionLabel(): (option: ApprovalOption, label?: MessageKey) => string {
  const { tr } = useI18n();
  return (option, label) => visibleText(tr(label ?? (option.label as MessageKey), option.labelParams));
}

export function OptionButton({ option, options, label, isCareful = false, disabled, onPick }: OptionButtonProps) {
  const labelOf = useOptionLabel();
  const key = option === defaultAllow(options) ? 'Enter' : option === defaultDeny(options) ? 'Escape' : undefined;
  const isMain = key !== undefined;
  const isShortcut = isMain && !(isCareful && key === 'Enter');
  return (
    <Button
      variant={key === 'Enter' ? 'primary' : isMain ? 'secondary' : 'ghost'} disabled={disabled} aria-keyshortcuts={isShortcut ? key : undefined} className={isMain ? undefined : 'chat-request__other'}
      title={!isShortcut ? undefined : key === 'Enter' ? 'Enter' : 'Esc'} testId={`approval-option-${option.id}`} onClick={() => onPick(option.id)}
    >
      {labelOf(option, label)}
    </Button>
  );
}
