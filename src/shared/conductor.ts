// Conductor channels ("Dyrygent", 1.3.0): a lead agent and its members work on one conversation. The mirror of Rust
// `unimux_chat::conductor`, which routes the messages and keeps the channels.
import { clampInt, isRecord } from './chat';
import type { MessageKey, MessageParams } from './i18n';

export interface ConductorChannel {
  id: string;
  name: string;
  projectId: string;
  leadAgentRef: string;
  memberAgentRefs: string[];
  /** How many members work at once. */
  maxParallel: number;
  /** How many tasks the lead may hand out for one message of the user. */
  maxAutoAssignmentsPerRequest: number;
}

/** A message of the user that members work on, as `chat:channels:requests` tells it. */
export interface ConductorRequestView {
  id: string;
  /** The start of the message. */
  text: string;
  /** The members it goes to now, by their refs; the id of a terminal cell the lead gave a task. */
  routedTo: string[];
  /** Those of them that wait until another one is done. */
  queued: string[];
  /** Whoever got a task -> its id in `automation.tasks`; also members it no longer goes to that had begun. */
  tasks: Record<string, string>;
  /** The lead chose them, not the text of the message. */
  byLead: boolean;
  createdAt: number;
  done: boolean;
  /** Unimux was closed before it was done; the rest goes on with the next message of the user in the channel. */
  held?: boolean;
}

/** `[min, max, default]`, for the members `[min, max]`. */
export const CHANNEL_LIMITS = { maxParallel: [1, 8, 2], maxAutoAssignmentsPerRequest: [1, 16, 8], members: [0, 12] } as const;

/**
 * A channel as it is saved (the same rules as Rust `normalize_channel`): numbers floored and clamped, each member once and
 * never the lead, which may be alone. `null` without an id, a name, a project, a lead or a list of members.
 */
export function normalizeConductorChannel(v: unknown): ConductorChannel | null {
  if (!isRecord(v)) return null;
  const text = (key: string): string => (typeof v[key] === 'string' ? v[key].trim() : '');
  const [id, name, projectId, leadAgentRef] = [text('id'), text('name'), text('projectId'), text('leadAgentRef')];
  if (!Array.isArray(v.memberAgentRefs)) return null;
  const refs = v.memberAgentRefs.filter((ref) => typeof ref === 'string').map((ref) => ref.trim());
  const memberAgentRefs = [...new Set(refs)].filter((ref) => ref && ref !== leadAgentRef).slice(0, CHANNEL_LIMITS.members[1]);
  if (!id || !name || !projectId || !leadAgentRef) return null;
  return {
    id,
    name,
    projectId,
    leadAgentRef,
    memberAgentRefs,
    maxParallel: clampInt(v.maxParallel, ...CHANNEL_LIMITS.maxParallel),
    maxAutoAssignmentsPerRequest: clampInt(v.maxAutoAssignmentsPerRequest, ...CHANNEL_LIMITS.maxAutoAssignmentsPerRequest),
  };
}

/** Whether `chat` is the conversation of the group: a group speaks through the chat of its lead. In its other chats a member does its part, and they are about that agent. */
export const isGroupChat = (chat: { agentRef: string; channelId?: string }, channel: ConductorChannel | null | undefined): channel is ConductorChannel =>
  channel?.id !== undefined && channel.id === chat.channelId && channel.leadAgentRef === chat.agentRef;

/** The agents of a group, the one that leads it first. */
export const agentsOf = ({ leadAgentRef, memberAgentRefs }: Pick<ConductorChannel, 'leadAgentRef' | 'memberAgentRefs'>): string[] => [leadAgentRef, ...memberAgentRefs.filter((ref) => ref !== leadAgentRef)];

/** Whether agents started by agents, members of a channel and parallel workflow steps get a git worktree of their own. */
export const memberWorktreesOn = (settings: { memberWorktrees?: boolean }): boolean => settings.memberWorktrees !== false;

/** The name in an agent ref: `project:p1:code-reviewer` is `code-reviewer`. */
export function agentName(agentRef: string): string {
  return agentRef.slice(agentRef.lastIndexOf(':') + 1);
}

/** The Agent mode thread behind an agent of the AI team (`thread:<id>`); null for a terminal cell and for the user. */
export const threadIdOf = (actor?: string): string | null => (actor?.startsWith('thread:') ? actor.slice('thread:'.length) : null);

/** What unimux itself writes as the reason of a cancelled task: in English, because the agents read it too. */
export const TASK_REASONS: Readonly<Record<string, MessageKey>> = {
  'The turn was interrupted.': 'Praca agenta została przerwana.',
  'Not started: the session was stopped.': 'Nie uruchomiono: sesja agenta została zatrzymana.',
  'Not started: the user stopped this task.': 'Nie uruchomiono: to zadanie zostało zatrzymane.',
  'Not started: the agent left the channel.': 'Nie uruchomiono: agent nie należy już do grupy.',
  'Not started: the agent has no approvals, so it gets no text of another member.': 'Nie uruchomiono: ten agent działa bez pytania o zgodę, więc nie dostaje tekstu od innych członków grupy.',
  // The provider gave no message.
  'The turn failed:': 'Agent nie dokończył pracy.',
  'agent closed': 'Agent zamknięty',
};
/** The same with an explanation after it, which is often in the language of the app already. */
export const TASK_REASON_STARTS: Readonly<Record<string, MessageKey>> = {
  'Not started: ': 'Nie uruchomiono: {reason}',
  'The turn failed: ': 'Agent nie dokończył pracy: {reason}',
};

/** Those of them that say the user, or the end of a session, stopped it before it began. */
const STOPPED_REASONS: ReadonlySet<string> = new Set([
  'Not started: the session was stopped.', 'Not started: the user stopped this task.', 'Not started: the agent left the channel.',
]);

/** Why a task ended as cancelled, which unimux calls all of these: `stopped` is what somebody wanted. */
export function endOfCancelled(reason: string | undefined): 'failed' | 'interrupted' | 'stopped' {
  if (reason === 'The turn was interrupted.') return 'interrupted';
  if (reason === undefined || STOPPED_REASONS.has(reason)) return 'stopped';
  return reason.startsWith('The turn failed') || reason.startsWith('Not started: ') ? 'failed' : 'stopped';
}

/** The reason of a blocked or cancelled task in the language of the window. What an agent wrote stays as it is. */
export function taskReason(text: string, tr: (key: MessageKey, params?: MessageParams) => string): string {
  if (Object.hasOwn(TASK_REASONS, text)) return tr(TASK_REASONS[text]);
  const start = Object.keys(TASK_REASON_STARTS).find((s) => text.startsWith(s));
  return start ? tr(TASK_REASON_STARTS[start], { reason: text.slice(start.length) }) : text;
}
