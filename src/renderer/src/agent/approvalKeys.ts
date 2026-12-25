/** What answers an approval request: the options behind Enter and Escape, and the decisions of plans and questions. */
import type { ApprovalDecision } from '../../../shared/chat';
import type { Answers, ApprovalOption, ApprovalRequest } from '../../../shared/chatEvents';

const firstOf = (options: readonly ApprovalOption[], ...kinds: ApprovalOption['kind'][]): ApprovalOption | null =>
  kinds.map((kind) => options.find((o) => o.kind === kind)).find((o) => o !== undefined) ?? null;

/** Never a permanent permission: that one takes a click. */
export const defaultAllow = (options: readonly ApprovalOption[]): ApprovalOption | null => firstOf(options, 'allowOnce', 'allowSession');

export const defaultDeny = (options: readonly ApprovalOption[]): ApprovalOption | null => firstOf(options, 'deny', 'cancel');

/** The option a key picks: Enter allows, Escape denies, and only with the focus inside the card. */
export function approvalKeyAction(
  e: { key: string; focusInCard: boolean; composing: boolean }, options: readonly ApprovalOption[],
): { optionId: string } | null {
  if (!e.focusInCard || e.composing) return null;
  const option = e.key === 'Enter' ? defaultAllow(options) : e.key === 'Escape' ? defaultDeny(options) : null;
  return option && { optionId: option.id };
}

/** Whether a new request may take the focus: never away from a message the user is writing. */
export function shouldFocusApproval(s: { visible: boolean; composerText: string }): boolean {
  return s.visible && s.composerText === '';
}

export function questionDecision(request: ApprovalRequest, answers: Answers): ApprovalDecision {
  return { optionId: firstOf(request.options, 'answer')?.id ?? 'answer', answers };
}

/** The option that approves a plan; a permanent one when the agent offers no other. */
export const planApproval = (options: readonly ApprovalOption[]): ApprovalOption | null => defaultAllow(options) ?? firstOf(options, 'allowAlways');

/** The answer with `optionId`. A plan is approved or refused, nothing else. */
export function decisionOf(request: ApprovalRequest, optionId: string): ApprovalDecision {
  if (request.kind !== 'plan' || optionId === planApproval(request.options)?.id) return { optionId };
  return { optionId: defaultDeny(request.options)?.id ?? DENY };
}

/** The service denies with an option the request does not have. */
const DENY = 'deny';

/** The refusal in the user's own words. Whatever they say, it never allows anything. */
export const refusal = (request: ApprovalRequest, note: string): ApprovalDecision => ({ optionId: defaultDeny(request.options)?.id ?? DENY, note });
