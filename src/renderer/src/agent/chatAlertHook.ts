/** Raises the alerts of chat threads from the `chat` stream, in either mode, and has the views of their folders read again after a turn. Loaded by `chatBoot` with the first thread. */
import type { AlertItem } from '../../../shared/alertBurst';
import { createAlertSoundThrottle, createTurnDedupe, type AlertDecision } from '../../../shared/alerts';
import type { ChatThread } from '../../../shared/chat';
import { chatAlertOf, decideChatAlert, type ChatAlert } from '../../../shared/chatAlerts';
import { raiseAgentAlert } from '../alerts';
import { tr } from '../i18n';
import { getS } from '../store';
import { noteThreadTurnEnd } from '../turnRefresh';
import { isThreadInFront } from './agentUi';
import { getThread, initThreadIndex } from './threadIndex';
import { chatWire, startChatWire } from './wire';

const allowSound = createAlertSoundThrottle();
const firstOfTurn = createTurnDedupe();

/** How long after the alert of a question the end of its turn is no news of its own. */
const SAME_NEWS_MS = 60_000;

/** When the alert of a request that still waits went out, by the id of the request. */
const alertedRequests = new Map<string, number>();
/** The open questions the user was alerted to, by the id of the question: the turn that asked, and when the alert went out. */
const alertedQuestions = new Map<string, { turnId: string; at: number }>();

/** A turn that ends right after the alert of its open question: "finished" would replace "needs you" and say the opposite. */
const hasJustAsked = (turnId: string | null): boolean =>
  [...alertedQuestions.values()].some((asked) => asked.turnId === turnId && Date.now() - asked.at < SAME_NEWS_MS);

const isLookingAt = (threadId: string): boolean => document.hasFocus() && isThreadInFront(threadId);

/** A thread the index has not heard of: its first events can come before `chat:threads` tells about it. */
async function findThread(threadId: string): Promise<ChatThread | undefined> {
  const threads = await window.mc.chat.list({ includeArchived: true }).catch(() => []);
  return threads.find((t) => t.id === threadId);
}

function itemOf({ id, title, projectId }: ChatThread, { event, errorCode, tookMs }: ChatAlert): AlertItem {
  const projectName = getS().projects.find((p) => p.id === projectId)?.name ?? '';
  return {
    event, cellId: '', threadId: id, label: title || tr('Nowy wątek'), projectId, projectName, tabId: '', tabName: '',
    errorCode, took: tookMs,
  };
}

async function raise(threadId: string, alert: ChatAlert, decision: AlertDecision): Promise<void> {
  const thread = getThread(threadId) ?? await findThread(threadId);
  if (thread) raiseAgentAlert(itemOf(thread, alert), decision);
}

/** Alerts as the settings say; whether the user gets to see or hear it. */
function alertFor(threadId: string, alert: ChatAlert): boolean {
  const { event, turnId } = alert;
  const isRepeated = !firstOfTurn(`thread:${threadId}`, event, turnId ?? undefined);
  const decision = decideChatAlert(getS().settings.alerts, {
    event, looking: isLookingAt(threadId), duplicate: isRepeated || event === 'done' && hasJustAsked(turnId), now: new Date(), allowSound,
  });
  if (!decision.notify && !decision.sound) return false;
  void raise(threadId, alert, decision);
  return true;
}

/** The agent stopped: what it changed shows in the Files tree and the Git panel, as after a turn of a cell. */
async function refreshFolderOf(threadId: string): Promise<void> {
  const thread = getThread(threadId) ?? await findThread(threadId);
  if (thread) noteThreadTurnEnd(thread.projectId, thread.worktree?.path);
}

let installed: Promise<void> | null = null;

/** Starts the alerts of this window (once). */
export function installChatAlerts(): Promise<void> {
  installed ??= install();
  return installed;
}

async function install(): Promise<void> {
  // Before the port starts: it hands over everything that waited in it.
  chatWire().onEvents((threadId, events) => {
    // A question that stays open after its request ended alerted with the request.
    const ended = events.find((event) => event.type === 'approvalDone');
    const requestAlertedAt = ended && alertedRequests.get(ended.requestId);
    for (const event of events) {
      if (event.type === 'itemCompleted') alertedQuestions.delete(event.item.id);
      if (event.type === 'approvalDone') alertedRequests.delete(event.requestId);
      const alert = chatAlertOf(event);
      if (!alert) continue;
      const isAskedAgain = ended !== undefined && event.type === 'itemStarted';
      const alertedAt = isAskedAgain ? requestAlertedAt : alertFor(threadId, alert) ? Date.now() : undefined;
      if (alertedAt === undefined) continue;
      if (event.type === 'approval') alertedRequests.set(event.request.requestId, alertedAt);
      if (event.type === 'itemStarted') alertedQuestions.set(event.item.id, { turnId: event.item.turnId, at: alertedAt });
    }
    if (events.some((event) => event.type === 'turnEnded' || event.type === 'approval')) void refreshFolderOf(threadId);
  });
  // Without the index every alert asks for its thread.
  await Promise.all([startChatWire(), initThreadIndex().catch(() => {})]);
}
