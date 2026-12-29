/** Alerts of chat threads (1.3.0): which events of the stream alert like a CLI cell does, and what the settings let through. */
import { decideEvent, type AlertDecision, type AlertEventId, type AlertSettings } from './alerts';
import type { ChatThread } from './chat';
import type { FailKind, ThreadEvent } from './chatEvents';
import { isSummaryTurn } from './contextUse';

export type ChatAlert = {
  event: AlertEventId;
  /** The turn that ended; `null` for a request, which always alerts. */
  turnId: string | null;
  /** A key of `ERROR_PHRASES`. */
  errorCode?: string;
  tookMs?: number;
};

/** The codes a cell reports for the same failures, so the notification says the same. */
export const FAIL_CODES: Record<FailKind, string> = {
  limit: 'rate_limit',
  auth: 'authentication_failed',
  'process-exited': 'cli-exited',
  provider: 'server_error',
  version: 'unknown',
  protocol: 'unknown',
};

/** The alert of an event; `null` for one that needs nobody, like a turn the user stopped. */
export function chatAlertOf(e: ThreadEvent): ChatAlert | null {
  if (e.type === 'approval') return { event: 'attention', turnId: null };
  // The turn often ends right after it: `chatAlertHook` says no "finished" when this alert was just raised.
  if (e.type === 'itemStarted' && e.item.kind === 'question' && e.item.state === 'open') return { event: 'attention', turnId: null };
  if (e.type !== 'turnEnded') return null;
  const { turnId, status, durationMs } = e;
  // The user asked for a summary of the chat: that is no answer, and a notice in the chat says how it went.
  if (isSummaryTurn(turnId)) return null;
  switch (status.status) {
    case 'completed': return { event: 'done', turnId, tookMs: durationMs };
    case 'failed': return { event: 'error', turnId, errorCode: FAIL_CODES[status.kind] };
    case 'interrupted': return null;
  }
}

/** Whether the end of a turn is news: in a chat the user writes in, and of the lead of a group. What agents and routines started tells only when it needs the user or fails. */
export const tellsDone = ({ automation, spawn, userWrote }: Pick<ChatThread, 'automation' | 'spawn' | 'userWrote'>): boolean => userWrote === true || !automation && !spawn;

export interface ChatAlertContext {
  event: AlertEventId;
  /** The thread is on the screen of a focused window: silent whatever `notifyWhenFocused` says. */
  looking: boolean;
  /** This turn alerted already, or just told of a question it left open. */
  duplicate: boolean;
  now: Date;
  allowSound?: (nowMs: number, event: AlertEventId) => boolean;
}

export function decideChatAlert(alerts: AlertSettings, { event, looking, duplicate, now, allowSound }: ChatAlertContext): AlertDecision {
  const none: AlertDecision = { event, notify: false, sound: null };
  if (duplicate) return { ...none, suppressed: 'duplicate' };
  if (!alerts.enabled) return { ...none, suppressed: 'disabled' };
  if (looking) return { ...none, suppressed: 'focused' };
  return decideEvent(alerts, event, now, allowSound);
}
