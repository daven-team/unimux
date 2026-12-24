/** Which section of the threads board (`ThreadsBoard.tsx`) each chat thread, CLI cell and waiting workflow run is in. */
import type { ChatThread } from '../../../shared/chat';
import type { FailKind } from '../../../shared/chatEvents';
import type { MessageKey } from '../../../shared/i18n';
import type { CellStatus } from '../../../shared/status';
import { ATTENTION_KINDS, needsYou, type WaitMark } from '../../../shared/waiting';
import { CUT_OFF, nextStepOf, queueWait } from './nextStep';
import type { ThreadModel } from './threadModel';

export type BoardSection = 'needsYou' | 'working' | 'waiting' | 'unread' | 'done';

export type BoardEntry =
  | { kind: 'thread'; threadId: string; title: string; agentRef: string; projectId: string; at: number }
  | { kind: 'cell'; cellId: string; title: string; projectId: string; tabId: string; at: number }
  | { kind: 'run'; run: WaitingRun; at: number };

export interface BoardCell {
  cellId: string;
  projectId: string;
  tabId: string;
  title: string;
  /** False for a shell or an SSH session: such a cell is never on the board. */
  agent: boolean;
  status: CellStatus | undefined;
  wait: WaitMark | undefined;
  /** Prompts in its queue. */
  queued: number;
  /** When it last ended a turn or asked for something; 0 when that is not known. */
  updatedAt: number;
}

/** A workflow run that waits for a decision of the user. */
export interface WaitingRun {
  runId: string;
  workflowId: string;
  projectId: string;
  /** The name of the workflow. */
  title: string;
  question: string;
  /** Since when it waits. */
  at: number;
}

/** What only the model of a thread knows; the thread index does not hold it. */
export interface HeldState {
  queued: number;
  /** The last turn ended on a usage limit. */
  limited: boolean;
  /** Why the last turn failed, other than on a usage limit. */
  failed?: FailKind;
  /** What the user has to go on with at rest: a queue that stands still, or work that the end of unimux cut off. */
  wait?: MessageKey;
}

export interface BoardInput {
  threads: readonly ChatThread[];
  cells: readonly BoardCell[];
  /** The workflow runs that wait for a decision. */
  runs?: readonly WaitingRun[];
  now: number;
  /** By thread id, for the threads whose model is loaded. */
  held?: Readonly<Record<string, HeldState>>;
}

/** Finished cells leave the board after this time; threads stay until they are archived. */
const DONE_CELL_MS = 24 * 60 * 60 * 1000;

const NOT_HELD: HeldState = { queued: 0, limited: false };

export function heldState(m: ThreadModel): HeldState {
  const { queue, order, entries } = m;
  const waitOf = (isCutOff = false): Pick<HeldState, 'wait'> => {
    const wait = isCutOff ? CUT_OFF : queue.length > 0 ? queueWait(m) : null;
    return wait ? { wait } : {};
  };
  for (let i = order.length - 1; i >= 0; i--) {
    const entry = entries.get(order[i]);
    if (entry?.kind !== 'turnEnd') continue;
    const kind = entry.status.status === 'failed' ? entry.status.kind : undefined;
    return { queued: queue.length, limited: kind === 'limit', ...(kind && kind !== 'limit' ? { failed: kind } : {}), ...waitOf(entry.isCutOff && nextStepOf(m, entry.turnId) !== null) };
  }
  return { queued: queue.length, limited: false, ...waitOf() };
}

function sectionOfThread({ needsYou: isAsking, status, unread }: ChatThread, { queued, limited, failed, wait }: HeldState): BoardSection {
  if (isAsking || status === 'needsYou' || status === 'error') return 'needsYou';
  if (status === 'working' || status === 'starting' || status === 'resuming') return 'working';
  // A limit passes by itself, and only then can the queue go on.
  if (failed || wait && !limited) return 'needsYou';
  if (queued > 0 || limited) return 'waiting';
  return unread > 0 ? 'unread' : 'done';
}

function sectionOfCell({ agent, status, wait, queued, updatedAt }: BoardCell, now: number): BoardSection | null {
  if (!agent) return null;
  const isUnseen = needsYou(wait);
  // The queue of an agent that exited waits for nothing.
  const hasQueue = queued > 0 && status !== 'exited';
  if (wait && ATTENTION_KINDS.has(wait.kind)) return 'needsYou';
  // An error pauses the queue, so one that was seen still holds the prompts until the user resumes them.
  if ((wait?.kind === 'error' || wait?.kind === 'failed') && (isUnseen || hasQueue)) return 'needsYou';
  if (status === 'working') return 'working';
  if (wait?.kind === 'limit') return 'waiting';
  if (isUnseen) return 'unread';
  if (hasQueue) return 'waiting';
  return now - updatedAt < DONE_CELL_MS ? 'done' : null;
}

/** Every entry in the first section it fits, the newest first. */
export function boardSections({ threads, cells, runs = [], now, held = {} }: BoardInput): Record<BoardSection, BoardEntry[]> {
  const sections: Record<BoardSection, BoardEntry[]> = { needsYou: [], working: [], waiting: [], unread: [], done: [] };
  for (const thread of threads) {
    if (thread.archived) continue;
    const { id, title, agentRef, projectId, updatedAt } = thread;
    sections[sectionOfThread(thread, held[id] ?? NOT_HELD)].push({ kind: 'thread', threadId: id, title, agentRef, projectId, at: updatedAt });
  }
  for (const cell of cells) {
    const section = sectionOfCell(cell, now);
    const { cellId, title, projectId, tabId, updatedAt } = cell;
    if (section) sections[section].push({ kind: 'cell', cellId, title, projectId, tabId, at: updatedAt });
  }
  for (const run of runs) sections.needsYou.push({ kind: 'run', run, at: run.at });
  for (const entries of Object.values(sections)) entries.sort((a, b) => b.at - a.at);
  return sections;
}
