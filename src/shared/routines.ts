// Routines ("Harmonogram", 1.3.0): prompts that run on a schedule. The types mirror the Rust crate `unimux-routines`, which
// computes the due times and validates what the user saves.
import type { ScriptRef } from './dashboard';
import { isProviderKey, type ProviderId } from './providers';

/** Day 0 is Sunday, `time` is "HH:MM" in the routine's time zone, `anchor` and `at` are ms since the epoch. */
export type Schedule =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekdays'; time: string }
  | { kind: 'weekly'; day: number; time: string }
  | { kind: 'monthly'; day: number; time: string }
  | { kind: 'interval'; minutes: number; anchor: number }
  | { kind: 'once'; at: number }
  | { kind: 'cron'; expr: string }
  /** Never by the clock: a request to the address of the routine starts it. Since version 2 of `routines.json`. */
  | { kind: 'webhook' };

export type CellMode = 'reuse' | 'new';
export type RoutineTarget =
  | { kind: 'agent'; agentRef: string; projectId: string }
  | { kind: 'cell'; projectId: string; profileId: string; cellMode: CellMode }
  /** Since version 2 of `routines.json`. */
  | { kind: 'workflow'; workflowId: string; projectId: string };
/** What happens to a due time that passed while unimux did not run. */
export type MissedPolicy = 'skip' | 'runOnce';
/** What happens when the provider's usage limit is reached at the due time. */
export type LimitPolicy = 'waitForReset' | 'skip' | 'otherAccount';
export type { ScriptRef };

export interface Routine {
  id: string;
  name: string;
  enabled: boolean;
  target: RoutineTarget;
  /** May be empty for a workflow, which has its own prompts. */
  prompt: string;
  schedule: Schedule;
  /** "local" or an IANA name. */
  timezone: string;
  missedPolicy: MissedPolicy;
  limitPolicy: LimitPolicy;
  /** Decides before a run whether the agent is needed. */
  checkScript?: ScriptRef;
  /** The agent may end a run without posting anything. */
  quiet: boolean;
  maxRunsPerDay: number;
  createdAt: number;
  updatedAt: number;
  /** The cell a `reuse` routine used last. */
  cellId?: string;
  /** What its runs work with instead of the choice of the agent. */
  model?: { provider: ProviderId; model: string | null; effort: string | null };
  /** Every run goes on in the same thread, `threadId`. */
  oneThread?: true;
  threadId?: string;
  /** The secret of a webhook. Never in `routines.list` or an answer of `routines.save`: only `routines.hook` tells it. */
  hookToken?: string;
  /** The failed runs in a row. */
  failures?: number;
}

/** `sent`: the prompt went to a cell, its end is not tracked. */
export type RunStatus = 'queued' | 'waitingForReset' | 'running' | 'sent' | 'completed' | 'noUpdate' | 'skipped' | 'failed';
export interface RoutineRun {
  id: string;
  routineId: string;
  dueAt: number;
  startedAt?: number;
  endedAt?: number;
  status: RunStatus;
  reason?: string;
  threadId?: string;
  cellId?: string;
  /** The run of the workflow it started. */
  workflowRunId?: string;
  resumeAt?: number;
}

/** What `routines:list` answers; `nextRuns` are the due times of the next 7 days, at most 50. */
export interface RoutineView extends Routine { nextRuns: number[]; lastRun: RoutineRun | null }

/** `count`: so many runs of a day in one entry, `failed` of them without success; `runId` is then the last one. */
export interface CalendarEntry {
  routineId: string; at: number; count?: number; failed?: number; state: 'planned' | RunStatus; runId?: string; threadId?: string; workflowRunId?: string;
}
/** The longest time one question of the calendar may cover, and the entries it answers. */
export const CALENDAR_LIMITS = { days: 45, entries: 2000 } as const;

/** What `routines:changed` says when an agent made an automation: which one, and in which chat. */
export interface AutomationMade { id: string; threadId: string }

export interface RoutinesApi {
  list(): Promise<RoutineView[]>;
  /** `error` is a message key. */
  save(r: Routine): Promise<{ ok: boolean; error?: string; routine?: Routine }>;
  remove(id: string): Promise<{ ok: boolean }>;
  runNow(id: string): Promise<{ ok: boolean; runId?: string; error?: string }>;
  history(id: string): Promise<RoutineRun[]>;
  /** The runs between two times, the planned ones too (`CALENDAR_LIMITS`). */
  calendar(fromMs: number, toMs: number): Promise<CalendarEntry[]>;
  /** How to start a routine with a webhook from outside; `renew` makes a new token. */
  hook(id: string, renew?: boolean): Promise<HookAnswer>;
}

/** `error` is a message key. `freePort`: another program has the port of the address, so nothing answers there; this one is free. */
export interface HookAnswer { ok: boolean; url?: string; command?: string; token?: string; port?: number; freePort?: number; error?: string }

/** The port of the webhooks while `settings.webhookPort` names none (`DEFAULT_PORT` of `unimux_routines::hook`). */
export const WEBHOOK_PORT = 47_615;
/** `settings.webhookPort` as saved; undefined for what is no port of a user. */
export const normalizeWebhookPort = (v: unknown): number | undefined => (isInt(v, 1024, 65_535) ? v : undefined);

/** An agent that a command from outside (`unimux --notify <id>`) wakes. */
export interface Wait {
  id: string;
  name: string;
  owner: { kind: 'cell'; cellId: string } | { kind: 'thread'; threadId: string };
  projectId: string;
  createdAt: number;
  timeoutAt: number;
  status: 'open' | 'notified' | 'timedOut' | 'closed';
  notifiedAt?: number;
}

export interface WaitsApi {
  /** The open waits of every project, and the ones that ended in the last 7 days. */
  list(): Promise<Wait[]>;
  /** False when the wait had ended before. */
  close(id: string): Promise<{ ok: boolean }>;
}

export const ROUTINE_LIMITS = { minIntervalMinutes: 10, maxIntervalMinutes: 10_080, runsPerDay: 24, maxRunsPerDay: 96 } as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isInt = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const isMs = (v: unknown): v is number => Number.isSafeInteger(v);

function normalizeSchedule(v: unknown): Schedule | null {
  if (!isObj(v)) return null;
  const { kind, minute, time, day, minutes, anchor, at, expr } = v;
  switch (kind) {
    case 'hourly': return isInt(minute, 0, 59) ? { kind, minute } : null;
    case 'daily':
    case 'weekdays': return isTime(time) ? { kind, time } : null;
    case 'weekly': return isInt(day, 0, 6) && isTime(time) ? { kind, day, time } : null;
    case 'monthly': return isInt(day, 1, 31) && isTime(time) ? { kind, day, time } : null;
    case 'interval':
      return isInt(minutes, ROUTINE_LIMITS.minIntervalMinutes, ROUTINE_LIMITS.maxIntervalMinutes) && isMs(anchor) ? { kind, minutes, anchor } : null;
    case 'once': return isMs(at) ? { kind, at } : null;
    // Only the number of fields: the Rust side reads the expression.
    case 'cron': return isText(expr) && expr.trim().split(/\s+/).length === 5 ? { kind, expr } : null;
    case 'webhook': return { kind };
    default: return null;
  }
}

function normalizeTarget(v: unknown): RoutineTarget | null {
  if (!isObj(v) || !isText(v.projectId)) return null;
  const { kind, projectId, agentRef, profileId, cellMode, workflowId } = v;
  if (kind === 'agent') return isText(agentRef) ? { kind, agentRef, projectId } : null;
  if (kind === 'cell' && isText(profileId) && (cellMode === 'reuse' || cellMode === 'new')) return { kind, projectId, profileId, cellMode };
  if (kind === 'workflow') return isText(workflowId) ? { kind, workflowId, projectId } : null;
  return null;
}

function normalizeModel(v: unknown): Routine['model'] | null {
  if (!isObj(v) || !isProviderKey(v.provider)) return null;
  const [model, effort] = [v.model ?? null, v.effort ?? null];
  if (!(model === null || typeof model === 'string') || !(effort === null || typeof effort === 'string')) return null;
  return { provider: v.provider, model, effort };
}

/**
 * A routine with its defaults filled in, or null when what makes it a routine is missing or broken. A broken check script
 * drops the routine as well: without the script the agent would start on every due time. So does a broken model, which the user
 * chose instead of the one of the agent.
 */
export function normalizeRoutine(v: unknown): Routine | null {
  if (!isObj(v) || !isText(v.id) || !isText(v.name) || typeof v.prompt !== 'string') return null;
  const target = normalizeTarget(v.target);
  const schedule = normalizeSchedule(v.schedule);
  if (!target || !schedule || !(target.kind === 'workflow' || isText(v.prompt))) return null;
  const routine: Routine = {
    id: v.id,
    name: v.name,
    enabled: v.enabled === true,
    target,
    prompt: v.prompt,
    schedule,
    timezone: isText(v.timezone) ? v.timezone : 'local',
    missedPolicy: v.missedPolicy === 'runOnce' ? 'runOnce' : 'skip',
    limitPolicy: v.limitPolicy === 'skip' || v.limitPolicy === 'otherAccount' ? v.limitPolicy : 'waitForReset',
    quiet: v.quiet === true,
    maxRunsPerDay: isInt(v.maxRunsPerDay, 1, ROUTINE_LIMITS.maxRunsPerDay) ? v.maxRunsPerDay : ROUTINE_LIMITS.runsPerDay,
    createdAt: isMs(v.createdAt) ? v.createdAt : 0,
    updatedAt: isMs(v.updatedAt) ? v.updatedAt : 0,
  };
  if (v.checkScript !== undefined && v.checkScript !== null) {
    const script = v.checkScript;
    if (!isObj(script) || !isText(script.projectId) || !Array.isArray(script.argv) || !script.argv.length || !script.argv.every((a) => typeof a === 'string')) return null;
    routine.checkScript = { argv: script.argv, projectId: script.projectId };
  }
  if (isText(v.cellId)) routine.cellId = v.cellId;
  if (v.model !== undefined && v.model !== null) {
    const model = normalizeModel(v.model);
    if (!model) return null;
    routine.model = model;
  }
  if (v.oneThread === true) routine.oneThread = true;
  if (isText(v.threadId)) routine.threadId = v.threadId;
  if (isText(v.hookToken)) routine.hookToken = v.hookToken;
  if (isInt(v.failures, 1, Number.MAX_SAFE_INTEGER)) routine.failures = v.failures;
  return routine;
}
