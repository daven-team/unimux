/** Raises the alerts of chat threads from the `chat` stream, in either mode, and has the views of their folders read again after a turn. Loaded by `chatBoot` with the first thread. */
import type { AlertItem } from '../../../shared/alertBurst';
import { createAlertSoundThrottle, createTurnDedupe } from '../../../shared/alerts';
import type { ChatThread } from '../../../shared/chat';
import { chatAlertOf, decideChatAlert, type ChatAlert } from '../../../shared/chatAlerts';
import type { ThreadEvent } from '../../../shared/chatEvents';
import { raiseAgentAlert } from '../alerts';
import { tr } from '../i18n';
import { getS } from '../store';
import { noteThreadTurnEnd } from '../turnRefresh';
import { isThreadInFront } from './agentUi';
import { getThread, initThreadIndex } from './threadIndex';
import { chatWire, startChatWire } from './wire';

const allowSound = createAlertSoundThrottle();
const firstOfTurn = createTurnDedupe();

/** The turns that asked the open questions, by the id of the question. */
const askedIn = new Map<string, string>();

function noteQuestion(event: ThreadEvent): void {
  if (event.type === 'itemStarted' && event.item.kind === 'question' && event.item.state === 'open') askedIn.set(event.item.id, event.item.turnId);
  if (event.type === 'itemCompleted') askedIn.delete(event.item.id);
}

/** A finished turn that left a question open: the user heard that the agent needs them, and "finished" would say the opposite. */
function isStillAsking(event: ThreadEvent): boolean {
  if (event.type !== 'turnEnded' || event.status.status !== 'completed' || ![...askedIn.values()].includes(event.turnId)) return false;
  const { notify, sound } = getS().settings.alerts.events.attention;
  return notify || sound.kind !== 'off';
}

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

async function alertFor(threadId: string, alert: ChatAlert): Promise<void> {
  const { event, turnId } = alert;
  const decision = decideChatAlert(getS().settings.alerts, {
    event, looking: isLookingAt(threadId), duplicate: !firstOfTurn(`thread:${threadId}`, event, turnId ?? undefined), now: new Date(), allowSound,
  });
  if (!decision.notify && !decision.sound) return;
  const thread = getThread(threadId) ?? await findThread(threadId);
  if (thread) raiseAgentAlert(itemOf(thread, alert), decision);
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
    const isAskedAgain = events.some((event) => event.type === 'approvalDone');
    for (const event of events) {
      noteQuestion(event);
      if (isAskedAgain && event.type === 'itemStarted' || isStillAsking(event)) continue;
      const alert = chatAlertOf(event);
      if (alert) void alertFor(threadId, alert);
    }
    if (events.some((event) => event.type === 'turnEnded' || event.type === 'approval')) void refreshFolderOf(threadId);
  });
  // Without the index every alert asks for its thread.
  await Promise.all([startChatWire(), initThreadIndex().catch(() => {})]);
}
