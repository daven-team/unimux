/** Raises the alerts of chat threads from the `chat` stream, in either mode. Loaded by `chatBoot` with the first thread. */
import type { AlertItem } from '../../../shared/alertBurst';
import { createAlertSoundThrottle, createTurnDedupe } from '../../../shared/alerts';
import type { ChatThread } from '../../../shared/chat';
import { chatAlertOf, decideChatAlert, type ChatAlert } from '../../../shared/chatAlerts';
import { raiseAgentAlert } from '../alerts';
import { tr } from '../i18n';
import { getS } from '../store';
import { isChatInFront, useAgentUi } from './agentUi';
import { getThread, initThreadIndex } from './threadIndex';
import { chatWire, startChatWire } from './wire';

const allowSound = createAlertSoundThrottle();
const firstOfTurn = createTurnDedupe();

const isLookingAt = (threadId: string): boolean =>
  document.hasFocus() && isChatInFront() && useAgentUi.getState().visibleThreadId === threadId;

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

let installed: Promise<void> | null = null;

/** Starts the alerts of this window (once). */
export function installChatAlerts(): Promise<void> {
  installed ??= install();
  return installed;
}

async function install(): Promise<void> {
  // Before the port starts: it hands over everything that waited in it.
  chatWire().onEvents((threadId, events) => {
    for (const event of events) {
      const alert = chatAlertOf(event);
      if (alert) void alertFor(threadId, alert);
    }
  });
  // Without the index every alert asks for its thread.
  await Promise.all([startChatWire(), initThreadIndex().catch(() => {})]);
}
