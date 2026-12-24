/** The frame of a request that waits for the user: its title, its keys and the way its answer goes out. */
import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { ApprovalDecision, ChatResult } from '../../../../shared/chat';
import type { ApprovalOption, ApprovalRequest } from '../../../../shared/chatEvents';
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import { visibleText } from '../../dashboard/scriptText';
import { errorText, tr as say, useI18n } from '../../i18n';
import { toast } from '../../store';
import { Button, type ButtonVariant } from '../../ui/Button';
import { Kbd } from '../../ui/Kbd';
import { approvalKeyAction, defaultAllow, defaultDeny } from '../approvalKeys';
import { chatFailure } from '../chatCall';
import { failureText, type ChatFailure } from '../chatErrors';
import { composerField } from '../composerField';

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
  async function send(call: () => Promise<ChatResult<object>>): Promise<boolean> {
    if (sending) return false;
    const card = document.activeElement?.closest<HTMLElement>('.chat-request');
    // Its buttons are about to be disabled and would lose the focus.
    card?.focus();
    setSending(true);
    const failure = await chatFailure(call);
    setSending(false);
    if (failure !== null) {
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

/** The class of the field for the reason of a denial. */
export const REASON_FIELD = 'chat-request__reason';

const TEXT_INPUT = 'input:not([type="radio"], [type="checkbox"])';
export const isTextField = (el: Element): boolean => el.matches(`textarea, ${TEXT_INPUT}`);

/** Two clicks or two presses of Enter within this time are one action: the second one is not about what came up between them. */
export const TWICE_MS = 500;

const cameUp = new WeakMap<Element, number>();

/** Gives the focus to a card the user did not go to. An Enter right then was meant for what had the focus before. */
export function focusNewCard(card: HTMLElement): void {
  cameUp.set(card, performance.now());
  card.focus();
}

/** Notes that a card came or went in the box of the requests: another button may stand under the pointer now. */
export function cardsMoved(box: HTMLElement): void {
  cameUp.set(box, performance.now());
}

const isJustUp = (el: Element | null): boolean => el !== null && performance.now() - (cameUp.get(el) ?? -Infinity) < TWICE_MS;

interface RequestCardProps {
  request: Pick<ApprovalRequest, 'requestId' | 'options'>;
  title: MessageKey;
  titleParams?: MessageParams;
  /** Answers with an option picked by its key. */
  onPick: (optionId: string) => void;
  /** The keys of the card itself, before the common ones; true when it took the key. */
  onKey?: (e: KeyboardEvent, card: HTMLElement) => boolean;
  children: ReactNode;
}

export function RequestCard({ request: { requestId, options }, title, titleParams, onPick, onKey, children }: RequestCardProps) {
  const { tr } = useI18n();
  const ref = useRef<HTMLDivElement>(null);

  function onKeyDown(e: KeyboardEvent): void {
    const card = ref.current!;
    const target = e.target as Element;
    // A held Enter would go on by itself: it sends the form and clicks the button that has the focus. In a reason it is a new line.
    if (e.key === 'Enter' && (e.repeat && !target.matches('textarea') || isJustUp(card))) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey && e.key.length > 1) return;
    if (!e.nativeEvent.isComposing && onKey?.(e, card)) {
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
    if (picked) {
      e.preventDefault();
      e.stopPropagation();
      onPick(picked.optionId);
    } else if (target === card && e.key.length === 1 && e.key !== ' ') {
      // The user writes and did not notice the card took the focus: the text goes where text belongs, and Enter after it too.
      // A message for the composer is no reason of a denial.
      (card.querySelector<HTMLElement>(`textarea:not(.${REASON_FIELD}), ${TEXT_INPUT}`) ?? composerField())?.focus();
    }
  }

  /** The second click of two on a button of the card before must not answer this one, which the user has not seen yet. */
  function onClickCapture(e: MouseEvent): void {
    if (!(e.target as Element).closest('.chat-request__options') || !isJustUp(ref.current!.closest('.chat-pending'))) return;
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div ref={ref} className="chat-request" role="group" aria-label={tr(title, titleParams)} tabIndex={0} data-testid={`approval-card-${requestId}`} onKeyDown={onKeyDown} onClickCapture={onClickCapture}>
      <div className="chat-request__title" role="alert">{tr(title, titleParams)}</div>
      {children}
    </div>
  );
}

interface OptionButtonProps {
  option: ApprovalOption;
  /** All options of the request: the keys pick among them. */
  options: readonly ApprovalOption[];
  label?: MessageKey;
  disabled: boolean;
  onPick: (optionId: string) => void;
}

export function OptionButton({ option, options, label, disabled, onPick }: OptionButtonProps) {
  const { tr } = useI18n();
  const key = option === defaultAllow(options) ? 'Enter' : option === defaultDeny(options) ? 'Escape' : undefined;
  const variant: ButtonVariant = key === 'Enter' ? 'primary' : option.kind === 'deny' ? 'danger' : 'secondary';
  return (
    <Button variant={variant} disabled={disabled} aria-keyshortcuts={key} testId={`approval-option-${option.id}`} onClick={() => onPick(option.id)}>
      {/* Our adapters send a message key, others the words of their agent, which show as they are. */}
      {visibleText(tr(label ?? (option.label as MessageKey), option.labelParams))}
      {key && <Kbd className="chat-request__key" combo={key === 'Enter' ? 'Enter' : 'Esc'} aria-hidden="true" />}
    </Button>
  );
}
