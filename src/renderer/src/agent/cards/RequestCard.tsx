/** The frame of a request that waits for the user: its title, its keys and the way its answer goes out. */
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ApprovalDecision } from '../../../../shared/chat';
import type { ApprovalOption, ApprovalRequest } from '../../../../shared/chatEvents';
import type { MessageKey } from '../../../../shared/i18n';
import { visibleText } from '../../dashboard/scriptText';
import { errorText, tr as say, useI18n } from '../../i18n';
import { toast } from '../../store';
import { Button, type ButtonVariant } from '../../ui/Button';
import { Kbd } from '../../ui/Kbd';
import { approvalKeyAction, defaultAllow, defaultDeny } from '../approvalKeys';
import { chatError } from '../chatCall';
import { composerField } from '../composerField';

export interface RequestProps {
  request: ApprovalRequest;
  /** The folder of the thread; empty while it is not known. */
  cwd: string;
}

/** Sends the answer to a request; the request stays until the service says it is settled. */
export function useRespond(requestId: string): { sending: boolean; respond: (decision: ApprovalDecision) => Promise<void> } {
  const [sending, setSending] = useState(false);
  async function respond(decision: ApprovalDecision): Promise<void> {
    if (sending) return;
    const card = document.activeElement?.closest<HTMLElement>('.chat-request');
    // Its buttons are about to be disabled and would lose the focus.
    card?.focus();
    setSending(true);
    const error = await chatError(() => window.mc.chat.respond(requestId, decision));
    setSending(false);
    if (error !== null) {
      toast(say('Nie udało się przekazać odpowiedzi agentowi: {error}', { error: errorText(error) }), 'error');
      return;
    }
    // Back to writing, unless the next request or the user took the focus meanwhile.
    const active = document.activeElement;
    if (card && (active === card || active === document.body)) composerField()?.focus();
  }
  return { sending, respond };
}

/** The class of the field for the reason of a denial. */
export const REASON_FIELD = 'chat-request__reason';

const isTextField = (el: Element): boolean => el.matches('textarea, input:not([type="radio"])');

interface RequestCardProps {
  request: ApprovalRequest;
  title: MessageKey;
  /** Answers with an option picked by its key. */
  onPick: (optionId: string) => void;
  children: ReactNode;
}

export function RequestCard({ request: { requestId, options }, title, onPick, children }: RequestCardProps) {
  const { tr } = useI18n();
  const ref = useRef<HTMLDivElement>(null);

  function onKeyDown(e: KeyboardEvent): void {
    const card = ref.current!;
    const target = e.target as Element;
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey && e.key.length > 1) return;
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
      (card.querySelector<HTMLElement>(`textarea:not(.${REASON_FIELD}), input:not([type="radio"])`) ?? composerField())?.focus();
    }
  }

  return (
    <div ref={ref} className="chat-request" role="group" aria-label={tr(title)} tabIndex={0} data-testid={`approval-card-${requestId}`} onKeyDown={onKeyDown}>
      <div className="chat-request__title" role="alert">{tr(title)}</div>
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
