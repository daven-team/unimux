// Workflows ("Przepływy pracy", 1.3.0): lists of steps with conditions, branches and approvals. The types mirror the Rust
// crate `unimux-routines`, which validates what the user saves and runs it.
import type { ScriptRef } from './routines';

export type WorkflowTrigger = 'manual' | `routine:${string}` | `wait:${string}`;
/** A CLI cell gives no typed answers, so its step declares no `outputs`. */
export type PromptTarget = { kind: 'agent'; agentRef: string } | { kind: 'cell'; profileId: string };

export type Step =
  /** `template` takes variables as `{{name}}`, `outputs` declares the answers in `name: type` lines. */
  | { kind: 'prompt'; id: string; title: string; target: PromptTarget; template: string; outputs: string }
  /** False ends the run. */
  | { kind: 'condition'; id: string; title: string; expr: string }
  | { kind: 'approval'; id: string; title: string; text: string }
  | { kind: 'notify'; id: string; title: string; text: string }
  /** `output` names the variable that takes the last line of the script's output. */
  | { kind: 'script'; id: string; title: string; script: ScriptRef; output?: string }
  | { kind: 'branch'; id: string; title: string; expr: string; thenSteps: Step[]; elseSteps: Step[] };
export type StepKind = Step['kind'];

export interface Workflow {
  id: string;
  name: string;
  projectId: string;
  /** 0 until it is saved for the first time. */
  version: number;
  steps: Step[];
  trigger: WorkflowTrigger;
  /** The variables a run is asked for at its start. */
  inputs: string[];
  /** Its runs always work in the folder of the project; without it a run takes a worktree while another one is open there. */
  inProjectFolder?: true;
  updatedAt: number;
  /**
   * Where the user put the steps on the canvas, by the id of the step or `trigger`, in whole pixels; the others lie where the
   * canvas puts them. A change of it alone makes no version.
   */
  layout?: Record<string, StepPlace>;
}
export interface StepPlace { x: number; y: number }

export type WorkflowRunStatus = 'running' | 'waitingTurn' | 'waitingApproval' | 'completed' | 'stopped' | 'failed' | 'cancelled';
export interface WorkflowStepRecord {
  stepId: string;
  status: 'running' | 'completed' | 'failed' | 'rejected' | 'cancelled';
  startedAt: number;
  endedAt?: number;
  notified: boolean;
  /**
   * The answers of a prompt, the result of a condition or branch, the last line of a script, or the text that a notification
   * or approval showed.
   */
  output?: unknown;
  /** What the user wrote at an approval, or why the step failed. */
  note?: string;
  /** Where a script ran, which is not the worktree of the run. */
  folder?: string;
}
export interface WorkflowRunState {
  runId: string;
  workflowId: string;
  workflowVersion: number;
  projectId: string;
  /** The steps of the version the run started with. */
  steps: Step[];
  vars: Record<string, unknown>;
  /** The variables that an agent gave with the start: a prompt has their values as data. */
  dataVars?: string[];
  /** Only of a run that an agent set off: the workflows and who of them had full access, as the user agreed to it. */
  agreed?: { id: string; version: number; fullAccess: string[] }[];
  /** The path to the current step; at a branch 0 is `thenSteps` and 1 is `elseSteps`. */
  cursor: number[];
  status: WorkflowRunStatus;
  currentStep?: string;
  log: WorkflowStepRecord[];
  startedAt: number;
  endedAt?: number;
  /** A message key; the note of the failed step says more. */
  error?: string;
  retryUsed: boolean;
  resent: boolean;
  /** "thread id" or "cell:<id>" by agent, or by step for steps in a cell. */
  threadIds: Record<string, string>;
  worktree?: string;
  /** Of the version the run started with. */
  inProjectFolder?: true;
  /** Why an open run stands still, when neither an agent works on it nor the user is asked. */
  waitsFor?: { kind: 'pauseEnd' } | { kind: 'limitReset'; at: number };
  /** Written by a newer unimux: only what this version understands is here, and nothing can be done with the run. */
  readOnly?: true;
  /** The run is a try of this one step. */
  onlyStep?: string;
}

export interface WorkflowsApi {
  list(projectId?: string): Promise<Workflow[]>;
  /**
   * `error` is a message key. `goesOn`: the version that an editor which saves by itself made before; the new one takes its place,
   * so an hour of work is one older version and not fifty.
   */
  save(workflow: Workflow, goesOn?: number): Promise<{ ok: boolean; error?: string; workflow?: Workflow }>;
  /** The older versions, the newest first. */
  versions(id: string): Promise<Workflow[]>;
  remove(id: string): Promise<{ ok: boolean }>;
  run(id: string, vars: Record<string, string>): Promise<{ ok: boolean; runId?: string; error?: string }>;
  runs(workflowId?: string): Promise<WorkflowRunState[]>;
  cancel(runId: string): Promise<{ ok: boolean }>;
  answerApproval(runId: string, stepId: string, approve: boolean, note?: string): Promise<{ ok: boolean }>;
  /** Tries one step. `missing`: the variables it needs and nobody gave. `error` is a message key. */
  runStep(id: string, stepId: string, vars?: Record<string, string>): Promise<{ ok: boolean; runId?: string; missing?: string[]; error?: string }>;
  /** Goes on with a failed run from the step that failed. */
  retry(runId: string): Promise<{ ok: boolean; error?: string }>;
}

/** A place in the tree: `[2]` is the third step, `[2, 'elseSteps', 0]` the first one in the else block of that branch. */
export type StepPath = (number | 'thenSteps' | 'elseSteps')[];

/** The steps with `edit` applied to the list that holds `path`; the same array when there is no such list. */
function editList(steps: Step[], path: StepPath, edit: (list: Step[], index: number) => Step[]): Step[] {
  const [index, block, ...rest] = path;
  if (typeof index !== 'number') return steps;
  if (block === undefined) return edit(steps, index);
  const branch = steps[index];
  if (branch?.kind !== 'branch' || typeof block !== 'string') return steps;
  const list = editList(branch[block], rest, edit);
  return list === branch[block] ? steps : steps.map((step, i) => (i === index ? { ...branch, [block]: list } : step));
}

const without = (list: Step[], index: number): Step[] => (list[index] ? list.filter((_, i) => i !== index) : list);

/** Puts `step` in front of the step at `path`, or at the end of its list. A path into nothing changes nothing. */
export function insertStep(steps: Step[], path: StepPath, step: Step): Step[] {
  return editList(steps, path, (list, index) => [...list.slice(0, index), step, ...list.slice(index)]);
}

export function removeStep(steps: Step[], path: StepPath): Step[] {
  return editList(steps, path, (list, index) => without(list, index));
}

/**
 * Moves the step at `from` in front of the step at `to`; both paths are the ones before the move. A move into the moved step
 * itself or along a path that does not exist changes nothing.
 */
export function moveStep(steps: Step[], from: StepPath, to: StepPath): Step[] {
  let moved: Step | undefined;
  const rest = editList(steps, from, (list, index) => {
    moved = list[index];
    return without(list, index);
  });
  if (!moved) return steps;
  const level = from.length - 1;
  const target = [...to];
  const start = from[level] as number;
  const there = target[level];
  // The steps after the moved one in its list are one place further to the front now.
  if (typeof there === 'number' && from.slice(0, level).every((part, i) => part === to[i])) {
    if (there === start && to.length > from.length) return steps;
    if (there > start) target[level] = there - 1;
  }
  const result = insertStep(rest, target, moved);
  return result === rest ? steps : result;
}

/** An empty step for the editor; `projectId` is the project of a script step. */
export function newStep(kind: StepKind, projectId = ''): Step {
  const base = { id: globalThis.crypto.randomUUID(), title: '' };
  switch (kind) {
    case 'prompt': return { kind, ...base, target: { kind: 'agent', agentRef: '' }, template: '', outputs: '' };
    case 'condition': return { kind, ...base, expr: '' };
    case 'approval':
    case 'notify': return { kind, ...base, text: '' };
    case 'script': return { kind, ...base, script: { argv: [], projectId } };
    case 'branch': return { kind, ...base, expr: '', thenSteps: [], elseSteps: [] };
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isText = (v: unknown): v is string => isStr(v) && v.trim() !== '';
const isTrigger = (v: unknown): v is WorkflowTrigger => v === 'manual' || (isStr(v) && /^(routine|wait):[^]*\S/.test(v));
const orEmpty = (v: unknown): string => (isStr(v) ? v : '');
const count = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);

function normalizeTarget(v: unknown): PromptTarget | null {
  if (!isObj(v)) return null;
  const { kind, agentRef, profileId } = v;
  if (kind === 'agent') return isStr(agentRef) ? { kind, agentRef } : null;
  return kind === 'cell' && isStr(profileId) ? { kind, profileId } : null;
}

function normalizeStep(v: unknown): Step | null {
  if (!isObj(v) || !isText(v.id)) return null;
  const { kind, expr, text, template, script, output } = v;
  const base = { id: v.id, title: orEmpty(v.title) };
  switch (kind) {
    case 'prompt': {
      const target = normalizeTarget(v.target);
      return target && isStr(template) ? { kind, ...base, target, template, outputs: orEmpty(v.outputs) } : null;
    }
    case 'condition': return isStr(expr) ? { kind, ...base, expr } : null;
    case 'approval':
    case 'notify': return isStr(text) ? { kind, ...base, text } : null;
    case 'script':
      if (!isObj(script) || !isStr(script.projectId) || !Array.isArray(script.argv) || !script.argv.every(isStr)) return null;
      return { kind, ...base, script: { argv: script.argv, projectId: script.projectId }, ...(isText(output) ? { output } : {}) };
    case 'branch': {
      const thenSteps = normalizeSteps(v.thenSteps ?? []);
      const elseSteps = normalizeSteps(v.elseSteps ?? []);
      return isStr(expr) && thenSteps && elseSteps ? { kind, ...base, expr, thenSteps, elseSteps } : null;
    }
    default: return null;
  }
}

function normalizeSteps(v: unknown): Step[] | null {
  if (!Array.isArray(v)) return null;
  const steps = v.map(normalizeStep);
  return steps.every((step) => step !== null) ? steps : null;
}

const MAX_PIXEL = 2 ** 31 - 1;
/** Only what is a place, in whole pixels (Rust `places` rounds the same way); undefined without any. */
function normalizeLayout(v: unknown): Record<string, StepPlace> | undefined {
  if (!isObj(v)) return undefined;
  const whole = (n: unknown): number => {
    const rounded = typeof n === 'number' ? Math.floor(n + 0.5) : NaN;
    return rounded >= -MAX_PIXEL - 1 && rounded <= MAX_PIXEL ? rounded : NaN;
  };
  const places = Object.entries(v).flatMap(([id, raw]) => {
    const place = isObj(raw) ? { x: whole(raw.x), y: whole(raw.y) } : { x: NaN, y: NaN };
    return Number.isNaN(place.x + place.y) ? [] : [[id, place] as const];
  });
  return places.length ? Object.fromEntries(places) : undefined;
}

/**
 * A workflow with its defaults filled in, or null when it is broken. One broken step drops the whole workflow: without that
 * step (an approval, a condition) the rest would do something else. Whether the texts make sense is for the Rust side to say.
 */
export function normalizeWorkflow(v: unknown): Workflow | null {
  if (!isObj(v) || !isText(v.id) || !isText(v.name) || !isText(v.projectId)) return null;
  const steps = normalizeSteps(v.steps);
  const trigger = v.trigger ?? 'manual';
  if (!steps || !isTrigger(trigger)) return null;
  const inputs = Array.isArray(v.inputs) ? v.inputs.filter(isText) : [];
  const layout = normalizeLayout(v.layout);
  return { id: v.id, name: v.name, projectId: v.projectId, version: count(v.version), steps, trigger, inputs, ...(v.inProjectFolder === true ? { inProjectFolder: true } : {}), updatedAt: count(v.updatedAt), ...(layout ? { layout } : {}) };
}
