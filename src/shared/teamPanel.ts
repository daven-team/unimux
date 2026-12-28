// The logic of the tab "Zadania" (AutomationPanel.tsx): the tasks in their order, who leads, the messages per agent, why a task
// does not move, and the texts the quick actions copy. Pure functions over the persisted automation state, tested in Node.
import type { ChatThread } from './chat';
import { CONTROL_ACTION } from './control';
import type { AppState, MarkKind } from './stateMarks';
import { stateOfWait, waitState, type WaitMark } from './waiting';
import { isClosedTask, type AgentMessage, type AgentRuntimeStatus, type AgentTask, type AutomationEvent, type TaskResult, type TaskStatus } from './automation';

/** What the state of a task is called, the same as in a group, and its mark. */
export const TASK_WORDS = {
  queued: { key: 'W kolejce', mark: null }, in_progress: { key: 'Pracuje', mark: 'working' }, blocked: { key: 'Zablokowane', mark: 'ask' },
  completed: { key: 'Gotowe', mark: 'done' }, cancelled: { key: 'Anulowane', mark: null },
} as const satisfies Record<TaskStatus, { key: string; mark: MarkKind | null }>;

/** A task concerns an agent when the agent works on it or assigned it. */
export const taskConcerns = (task: AgentTask, cellId: string): boolean => task.cellId === cellId || task.fromCellId === cellId;
/** A message concerns an agent when the agent sent or received it. */
export const messageConcerns = (message: AgentMessage, cellId: string): boolean => message.toCellId === cellId || message.fromCellId === cellId;

const byNewest = (a: { updatedAt: number }, b: { updatedAt: number }) => b.updatedAt - a.updatedAt;

const OPEN_ORDER: Partial<Record<TaskStatus, number>> = { blocked: 0, in_progress: 1, queued: 2 };

/**
 * The open tasks: blocked ones first (they need someone), then those in work, the newest change first, then the queue in the
 * order they will be worked on. The closed ones, newest first. `cellId`: only what concerns that agent.
 */
export function taskLists(tasks: readonly AgentTask[], cellId?: string): { open: AgentTask[]; done: AgentTask[] } {
  const shown = cellId ? tasks.filter((t) => taskConcerns(t, cellId)) : tasks;
  const order = (task: AgentTask): number => OPEN_ORDER[task.status] ?? 0;
  return {
    open: shown.filter((t) => !isClosedTask(t)).sort((a, b) => order(a) - order(b) || (a.status === 'queued' ? a.createdAt - b.createdAt : byNewest(a, b))),
    done: shown.filter(isClosedTask).sort(byNewest),
  };
}

/** Who hands out the work: the agent that gave the newest open task, else the newest one at all, else the first of `leads`; one that is gone (`isHere`) leads nobody. */
export function leadOf(tasks: readonly AgentTask[], leads: readonly string[] = [], isHere: (cellId: string) => boolean = () => true): string | undefined {
  const given = tasks.filter((t) => t.fromCellId && isHere(t.fromCellId)).sort((a, b) => Number(isClosedTask(a)) - Number(isClosedTask(b)) || b.createdAt - a.createdAt);
  return given[0]?.fromCellId ?? leads[0];
}

/** Prerequisites of a task that have not completed yet (a missing one counts as open, like main's blockedBy). */
export function openPrerequisites(task: AgentTask, tasks: readonly AgentTask[]): Array<{ id: string; task?: AgentTask }> {
  if (!task.dependsOn?.length) return [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return task.dependsOn.filter((id) => byId.get(id)?.status !== 'completed').map((id) => ({ id, task: byId.get(id) }));
}

/** The messages with one agent; every message is in one thread only. */
export interface Thread { cellId: string; last: AgentMessage }

/**
 * The messages by agent, the most recent thread first. One of the user is with the agent that gets it. One between two agents is
 * with the one that has the fewer others to write with, so a lead does not collect what belongs to its workers; where both have
 * as many, with the one that was written to first.
 */
export function messageThreads(messages: readonly AgentMessage[]): Thread[] {
  const sorted = [...messages].sort((a, b) => a.createdAt - b.createdAt);
  const others = new Map<string, Set<string>>();
  const meets = (cellId: string, other: string) => others.set(cellId, (others.get(cellId) ?? new Set()).add(other));
  for (const { fromCellId, toCellId } of sorted) if (fromCellId) { meets(fromCellId, toCellId); meets(toCellId, fromCellId); }
  const ofPair = new Map<string, string>();
  const threads = new Map<string, Thread>();
  for (const message of sorted) {
    const { fromCellId, toCellId } = message;
    let cellId = toCellId;
    if (fromCellId) {
      const pair = [fromCellId, toCellId].sort().join('\n');
      if (!ofPair.has(pair)) ofPair.set(pair, others.get(fromCellId)!.size < others.get(toCellId)!.size ? fromCellId : toCellId);
      cellId = ofPair.get(pair)!;
    }
    threads.set(cellId, { cellId, last: message });
  }
  return [...threads.values()].sort((a, b) => b.last.createdAt - a.last.createdAt);
}

/** The messages of a thread (or all of them for null), oldest first, the way a conversation reads. */
export function threadMessages(messages: readonly AgentMessage[], cellId: string | null): AgentMessage[] {
  return (cellId ? messages.filter((m) => messageConcerns(m, cellId)) : [...messages]).sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Activity of the project, newest first; only what has a word (`isTold`). Whatever the limit, an entry about a use of a program is
 * in it: its steps and pictures are on the disk for as long as it is there, and there is no other way to them.
 */
export function activityOf(events: readonly AutomationEvent[], projectId: string, limit = 100, isTold: (action: string) => boolean = () => true): AutomationEvent[] {
  const out: AutomationEvent[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const { projectId: of, action } = events[i];
    if (of === projectId && isTold(action) && (out.length < limit || action === CONTROL_ACTION)) out.push(events[i]);
  }
  return out;
}

/**
 * What stands under the word of an event. The log has the names of our own tools and ids in it, which say nothing to a person:
 * of an action in unimux only its target stays, of a start only the agents. `nameOf`: of a cell the log knows by its id.
 */
export function activityDetail({ action, detail }: Pick<AutomationEvent, 'action' | 'detail'>, nameOf: (cellId: string) => string | undefined): string {
  if (action.startsWith('app_')) return /^\S+ \S+: ([\s\S]*)$/.exec(detail)?.[1] ?? '';
  if (action.startsWith('agent_spawn')) return / -> (.*) \(depth \d/.exec(detail)?.[1] ?? '';
  return nameOf(detail) ?? (/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(detail) ? '' : detail);
}

/** What "Kopiuj wynik" copies: the summary, then branch and commit, files and tests as plain lines. */
export function resultText(result: TaskResult): string {
  const lines = [result.summary.trim()];
  const ref = [result.branch, result.commit].filter(Boolean).join(' @ ');
  if (ref) lines.push('', ref);
  if (result.files.length) lines.push('', ...result.files.map((f) => `- ${f}`));
  if (result.tests.length) lines.push('', ...result.tests.map((t) => `- ${t}`));
  return lines.join('\n');
}

/**
 * "Przydziel ponownie": a new task with the same title and instructions, for the same agent (a closed task, which never
 * reopens) or for another one (an open task whose agent was closed; the old task is then cancelled).
 */
export function reassignInput(task: AgentTask, cellId = task.cellId): { cellId: string; title: string; prompt: string } {
  return { cellId, title: task.title, prompt: task.prompt };
}

/** How many open tasks the project has. */
export const openTaskCount = (tasks: readonly AgentTask[], projectId: string | null): number => tasks.reduce((n, t) => (t.projectId === projectId && !isClosedTask(t) ? n + 1 : n), 0);

/** Whether the project has a task or a message: only then there is something to show. */
export const hasTeamWork = ({ tasks, messages }: { tasks: readonly AgentTask[]; messages: readonly AgentMessage[] }, projectId: string | null): boolean =>
  tasks.some((t) => t.projectId === projectId) || messages.some((m) => m.projectId === projectId);

/** How long the agents may be cut off before it is said: most of it is over by itself before anybody reads a word. */
export const CUT_OFF_QUIET_MS = 15_000;

// ── stuck tasks (1.1.4) ──────────────────────────────────────────────────────

/** How long a queued task's agent may stay off MCP (since the task was created or the agent started) before it counts as stuck. */
export const NEVER_STARTED_MS = 90_000;

/**
 * Why an open task does not move: its agent never connected to MCP, its CLI ended, its cell was closed (or its grid sent to
 * the history), or it stopped and waits: for the user's answer, for a limit (`limit`) or after an error (`failed`).
 */
export type StuckKind = 'never-started' | 'ended' | 'closed' | 'waiting';
export interface Stuck {
  kind: StuckKind;
  /** The CLI's exit code (ended), when known and not 0. */
  code?: number;
  /** The cell is in a closed grid (closed). */
  archived?: boolean;
  /** What it waits for, or how its turn ended (waiting). */
  state?: 'question' | 'permission' | 'limit' | 'failed';
  /** What it asks to be allowed: a cell knows the tool, a chat the request. */
  tool?: string;
  what?: string;
  /** The code of the error its turn ended with. */
  error?: string;
}

/** What the renderer knows about an agent: its cell, the MCP connection, main's runtime status and the terminal's detail. */
export interface AgentHealth {
  /** The cell is in an open grid of the project. */
  open: boolean;
  /** The cell is in a closed grid (the project's history). */
  archived?: boolean;
  /** Connected to unimux's MCP server now. */
  connected: boolean;
  runtime?: AgentRuntimeStatus;
  /** What its cell waits for (ui.waits). */
  wait?: WaitMark;
  /** The agent CLI ended and its shell is back (status detail cli-exited), with its exit code when known. */
  cliExited?: boolean;
  exitCode?: number;
  /** When the agent last started, when the renderer saw it. */
  startedAt?: number;
}

/**
 * What an agent that stopped says by its cell, null when only its runtime status is known: that one is `needs_attention` for
 * every turn of Codex that ended. A limit and an error hold it up also after the user has read them.
 */
export function stoppedState(runtime: AgentRuntimeStatus | undefined, wait: WaitMark | undefined): AppState | null {
  if (!wait || (runtime !== 'ready' && runtime !== 'needs_attention')) return null;
  return wait.kind === 'done' ? stateOfWait(wait) : waitState(wait.kind);
}

/**
 * Why an open task is stuck, or null. `baseline` is the earliest moment the agent could have connected (the window's start:
 * after a restart of the app its agents start again, and an old task must not count as stuck before they had the chance).
 */
export function taskStuck(task: AgentTask, health: AgentHealth | undefined, now: number, baseline = 0): Stuck | null {
  if (isClosedTask(task)) return null;
  if (!health?.open) return health?.archived ? { kind: 'closed', archived: true } : { kind: 'closed' };
  if (health.cliExited || health.runtime === 'exited') return health.exitCode ? { kind: 'ended', code: health.exitCode } : { kind: 'ended' };
  const state = stoppedState(health.runtime, health.wait);
  if (state === 'limit' || state === 'failed') return { kind: 'waiting', state, ...(health.wait?.error ? { error: health.wait.error } : {}) };
  // The status alone tells of no question: Codex has it after every turn.
  if (state === 'question' || state === 'permission') return { kind: 'waiting', state, ...(health.wait?.tool ? { tool: health.wait.tool } : {}) };
  if (task.status === 'queued' && !health.connected && now - Math.max(task.createdAt, health.startedAt ?? 0, baseline) > NEVER_STARTED_MS) return { kind: 'never-started' };
  return null;
}

/**
 * The same for a task of an Agent mode thread, `undefined` when there is no such thread. Its status is not a reason: a session
 * that rests or stopped starts again with its next message, and the conductor closes the tasks no turn will do any more (at
 * the start of unimux also those of the last run that belong to no request).
 */
export function threadTaskStuck(task: AgentTask, thread: Pick<ChatThread, 'archived' | 'needsYou' | 'status' | 'asks'> | undefined): Stuck | null {
  if (isClosedTask(task)) return null;
  if (!thread || thread.archived) return { kind: 'closed' };
  if (!thread.needsYou && thread.status !== 'needsYou') return null;
  // As its row in the list of chats says it.
  const state = thread.asks?.kind ?? 'question';
  return { kind: 'waiting', state, ...(state === 'permission' && thread.asks?.text ? { what: thread.asks.text } : {}) };
}

const STUCK_ORDER: Record<StuckKind, number> = { ended: 0, closed: 1, 'never-started': 2, waiting: 3 };

/** The state of an agent's row: the most serious reason among its open tasks (an ended CLI first). */
export function agentStuck(cellId: string, tasks: readonly AgentTask[], stuck: ReadonlyMap<string, Stuck>): Stuck | null {
  let worst: Stuck | null = null;
  for (const task of tasks) {
    const s = task.cellId === cellId ? stuck.get(task.id) : undefined;
    if (s && (!worst || STUCK_ORDER[s.kind] < STUCK_ORDER[worst.kind])) worst = s;
  }
  return worst;
}

/** An agent whose open tasks cannot move until the user acts (a row of the banner). */
export interface StuckAgent { cellId: string; kind: Exclude<StuckKind, 'waiting'>; code?: number; archived?: boolean; taskIds: string[] }

/**
 * The banner at the top of the tasks: one row per agent that does not run (never started, ended, closed) with its stuck
 * tasks, the oldest first; the agents in the order of their oldest stuck task. A task waiting for the user's answer is not
 * in it (its agent runs; the badge says it).
 */
export function stuckAgents(tasks: readonly AgentTask[], stuck: ReadonlyMap<string, Stuck>): StuckAgent[] {
  const agents = new Map<string, StuckAgent>();
  for (const task of [...tasks].sort((a, b) => a.createdAt - b.createdAt)) {
    const s = stuck.get(task.id);
    if (!s || s.kind === 'waiting') continue;
    const agent = agents.get(task.cellId);
    if (agent) agent.taskIds.push(task.id);
    else agents.set(task.cellId, { cellId: task.cellId, kind: s.kind, ...(s.code ? { code: s.code } : {}), ...(s.archived ? { archived: true } : {}), taskIds: [task.id] });
  }
  return [...agents.values()];
}

/** When the task entered its current state: a queued task when it was created, others at their last change (main bumps updatedAt on every status change). */
export const stateSince = (task: AgentTask): number => (task.status === 'queued' ? task.createdAt : task.updatedAt);

export { polishPlural } from './plural';
