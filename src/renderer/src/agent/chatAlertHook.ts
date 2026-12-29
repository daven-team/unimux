/** Raises the alerts of chat threads from the `chat` stream, in either mode, and has the views of their folders read again after a turn. Loaded by `chatBoot` with the first thread. */
import type { AlertItem } from '../../../shared/alertBurst';
import { createAlertSoundThrottle, createTurnDedupe, type AlertDecision } from '../../../shared/alerts';
import { agentModeSettingsOf, type ChatThread } from '../../../shared/chat';
import { isAskedByAgent, owesTo, sentToThread } from '../../../shared/agentTalk';
import { chatAlertOf, decideChatAlert, tellsDone, type ChatAlert } from '../../../shared/chatAlerts';
import { raiseAgentAlert } from '../alerts';
import { readAgentLooks } from '../catalog/agentLooks';
import { getS } from '../store';
import { noteThreadTurnEnd } from '../turnRefresh';
import { isNameKnown, nameOfAgent } from './agentDirectory';
import { isThreadInFront } from './agentUi';
import { listChannels } from './channelIndex';
import { shownTitle } from './machineLine';
import { getThread, initThreadIndex, isThreadOnDesk, listThreads, whenThread } from './threadIndex';
import { useVoice } from './voice/voiceState';
import { chatWire, startChatWire } from './wire';

const allowSound = createAlertSoundThrottle();
const firstOfTurn = createTurnDedupe();

/** How long after the alert of a question the end of its turn is no news of its own. */
const SAME_NEWS_MS = 60_000;

/** When the alert of a request that still waits went out, by the id of the request. */
const alertedRequests = new Map<string, number>();
/** The open questions the user was alerted to, by the id of the question: the turn that asked, and when the alert went out. */
const alertedQuestions = new Map<string, { turnId: string; at: number }>();

/** The threads whose turn works for another agent: the end of it is no news for the user, unless they wrote into it. */
const forAgents = new Set<string>();

/** The threads that wrote to another agent in the turn that runs. */
const asksOthers = new Set<string>();
/** Whether the turn ended to wait for other agents: the news is the answer that comes after theirs. */
const waitsForOthers = (threadId: string, turnId: string): boolean =>
  asksOthers.has(threadId) || listThreads({ includeArchived: true }).some((t) => owesTo(t, threadId, turnId));

/** A turn that ends right after the alert of its open question: "finished" would replace "needs you" and say the opposite. */
const hasJustAsked = (turnId: string | null): boolean =>
  [...alertedQuestions.values()].some((asked) => asked.turnId === turnId && Date.now() - asked.at < SAME_NEWS_MS);

/** In this window, or in the small one on the desktop. */
const isLookingAt = (threadId: string): boolean => document.hasFocus() && isThreadInFront(threadId) || isThreadOnDesk(threadId);

/** A thread the index has not heard of: its first events can come before `chat:threads` tells about it. */
async function findThread(threadId: string): Promise<ChatThread | undefined> {
  const threads = await window.mc.chat.list({ includeArchived: true }).catch(() => []);
  return threads.find((t) => t.id === threadId);
}

/** The list hears of a question or of an answer a moment after the stream; a notification does not wait longer for the words. */
const WORDS_WAIT_MS = 500;

/** Whether the list has the words of `event` already. */
function hasWords(t: ChatThread | undefined, event: ChatAlert['event']): t is ChatThread {
  if (!t || event === 'error') return t !== undefined;
  return event === 'attention' ? t.asks !== undefined : t.status !== 'working' && t.lastMessage?.from === 'agent';
}

/** The thread once the list has the words, or as it is after a while. */
async function threadWith(threadId: string, event: ChatAlert['event']): Promise<ChatThread | undefined> {
  await whenThread(threadId, (t) => hasWords(t, event), WORDS_WAIT_MS);
  return getThread(threadId) ?? await findThread(threadId);
}

/** The name of an own agent is in its file, which nothing has read yet when unimux started in CLI mode. */
const readName = (agentRef: string): Promise<void> =>
  Promise.race([readAgentLooks([agentRef]), new Promise<void>((resolve) => { setTimeout(resolve, WORDS_WAIT_MS); })]).catch(() => undefined);

function itemOf(thread: ChatThread, { event, errorCode, tookMs }: ChatAlert): AlertItem {
  const { id, agentRef, projectId, asks, lastMessage } = thread;
  const projectName = getS().projects.find((p) => p.id === projectId)?.name ?? '';
  return {
    event, cellId: '', threadId: id, label: nameOfAgent(agentRef), title: shownTitle(thread), projectId, projectName, tabId: '', tabName: '',
    errorCode, took: tookMs, text: event === 'attention' ? asks?.text : lastMessage?.from === 'agent' ? lastMessage.text : undefined,
    asks: event === 'attention' ? asks?.kind : undefined,
  };
}

async function raise(threadId: string, alert: ChatAlert, decision: AlertDecision): Promise<void> {
  const known = getThread(threadId);
  const naming = known && !isNameKnown(known.agentRef) ? readName(known.agentRef) : null;
  const thread = hasWords(known, alert.event) ? known : await threadWith(threadId, alert.event);
  if (!thread || isQuiet(thread) || alert.event === 'done' && !tellsDone(thread)) return;
  if (naming) await naming;
  else if (!isNameKnown(thread.agentRef)) await readName(thread.agentRef);
  raiseAgentAlert(itemOf(thread, alert), decision);
}

/**
 * The user wants to hear nothing of this chat; its state still shows in the list. The conversation of a group goes by the switch of
 * the group alone, as its settings show no other; the chat in which a member does its part goes by both.
 */
function isQuiet({ agentRef, channelId }: ChatThread): boolean {
  const { agents } = agentModeSettingsOf(getS().settings);
  if (channelId !== undefined && agents?.[`channel:${channelId}`]?.isQuiet) return true;
  const isOfGroup = channelId !== undefined && listChannels().some((channel) => channel.id === channelId && channel.leadAgentRef === agentRef);
  return !isOfGroup && agents?.[agentRef]?.isQuiet === true;
}

/** Alerts as the settings say; whether the user gets to see or hear it. */
function alertFor(threadId: string, alert: ChatAlert): boolean {
  const known = getThread(threadId);
  if (known && isQuiet(known)) return false;
  const { event, turnId } = alert;
  const isRepeated = !firstOfTurn(`thread:${threadId}`, event, turnId ?? undefined);
  // The answer is read aloud, and the sound would come into the microphone.
  const isRead = event === 'done' && useVoice.getState().talk === threadId;
  const decision = decideChatAlert(getS().settings.alerts, {
    event, looking: isLookingAt(threadId), duplicate: isRepeated || event === 'done' && hasJustAsked(turnId), now: new Date(), allowSound: isRead ? () => false : allowSound,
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
      if (event.type === 'userMessage') forAgents[isAskedByAgent(event.text) ? 'add' : 'delete'](threadId);
      const alert = chatAlertOf(event);
      if (event.type === 'itemCompleted' && sentToThread(event.item) !== null) asksOthers.add(threadId);
      const isForAgent = event.type === 'turnEnded' && forAgents.delete(threadId);
      const isToGoOn = event.type === 'turnEnded' && waitsForOthers(threadId, event.turnId);
      if (event.type === 'turnEnded') asksOthers.delete(threadId);
      if (!alert || (isForAgent || isToGoOn) && alert.event === 'done') continue;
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
