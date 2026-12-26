/** How the runs of routines and workflows are shown. */
import { isCliId } from '../../../shared/cliStatus';
import type { MessageKey } from '../../../shared/i18n';
import { PAUSE_LABEL } from '../../../shared/promptQueue';
import { getProfile } from '../../../shared/state';
import type { RoutineRun, RunStatus } from '../../../shared/routines';
import { runReason } from '../../../shared/scheduleText';
import type { AppState as WorkState } from '../../../shared/stateMarks';
import type { AppState, Cell } from '../../../shared/types';
import type { WorkflowRunState, WorkflowRunStatus, WorkflowStepRecord } from '../../../shared/workflows';
import type { tr as translator } from '../i18n';
import { pageWords } from './pageWords';

type Tr = typeof translator;

export const runTime = (at: number, language: string): string =>
  new Date(at).toLocaleString(language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const clock = (at: number, language: string): string => new Date(at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });

/** The same as a short text: only the time for one of today. */
export const shortTime = (at: number, language: string): string =>
  (new Date(at).toDateString() === new Date().toDateString() ? clock(at, language) : runTime(at, language));

/** A time to come: today and tomorrow by their names. */
export function comingTime(at: number, now: number, language: string): string {
  const days = [0, 1].find((ahead) => new Date(at).toDateString() === new Date(new Date(now).setDate(new Date(now).getDate() + ahead)).toDateString());
  return days === undefined ? runTime(at, language) : `${new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(days, 'day')} ${clock(at, language)}`;
}

/** What a run or a step does, in the one language of states (`stateMarks.ts`). */
export interface RunLook {
  state: WorkState;
  /** Until when a limit holds. */
  until?: number;
  /** What became of one at rest that is no success: a quiet word without a mark. */
  word?: MessageKey;
}

const resting = (word?: MessageKey): RunLook => ({ state: 'rest', word });

const WORKFLOW_RUN_LOOK: Readonly<Record<WorkflowRunStatus, RunLook>> = {
  running: { state: 'working' }, waitingTurn: { state: 'working' }, waitingApproval: { state: 'permission' }, completed: { state: 'done' },
  stopped: resting('Zatrzymano'), failed: { state: 'failed' }, cancelled: resting('Przerwane'),
};
/** `sent` is no end: the cell took the prompt then, and nobody follows its work. */
const ROUTINE_RUN_LOOK: Readonly<Record<RunStatus, RunLook>> = {
  queued: { state: 'working' }, running: { state: 'working' }, waitingForReset: { state: 'limit' }, sent: resting('Wysłano'), completed: { state: 'done' },
  noUpdate: { state: 'done' }, skipped: resting('Pominięto'), failed: { state: 'failed' },
};
/** A step the run did not come to is `pending` while the run may still come to it, then `skipped`. */
const STEP_LOOK: Readonly<Record<WorkflowStepRecord['status'] | 'pending' | 'skipped', RunLook>> = {
  running: { state: 'working' }, completed: { state: 'done' }, failed: { state: 'failed' }, rejected: resting('Odrzucono'), cancelled: resting(), pending: resting(), skipped: resting(),
};

export function workflowRunLook({ status, waitsFor, log }: Pick<WorkflowRunState, 'status' | 'waitsFor' | 'log'>): RunLook {
  if (waitsFor?.kind === 'limitReset') return { state: 'limit', until: waitsFor.at };
  // Nobody works while everything is paused; the run says so beside it.
  if (waitsFor?.kind === 'pauseEnd') return resting();
  // It was stopped by the user's own no, or by a condition that was not met.
  return status === 'stopped' && log.some((record) => record.status === 'rejected') ? resting('Odrzucono') : WORKFLOW_RUN_LOOK[status];
}

/** A queued one with a cell waits there until its agent can take the prompt; without one it is being started. */
export const routineRunLook = ({ status, resumeAt, cellId }: Pick<RoutineRun, 'status' | 'resumeAt' | 'cellId'>): RunLook =>
  (status === 'queued' && cellId ? resting('W kolejce') : { ...ROUTINE_RUN_LOOK[status], until: resumeAt });

export const stepLook = (status: keyof typeof STEP_LOOK): RunLook => STEP_LOOK[status];

/** Why a run of a task did not go through, or what it waits for; a key or what the system said, for `errorText`. */
export function routineRunNote(run: Pick<RoutineRun, 'status' | 'reason'>): string | null {
  if (run.status === 'noUpdate') return 'Nic nowego' satisfies MessageKey;
  const reason = runReason(run);
  return reason && pageWords(reason);
}

export const isOpenRun = ({ status }: WorkflowRunState): boolean => status === 'running' || status === 'waitingTurn' || status === 'waitingApproval';

/** What the prompt of a run that waits in a cell waits for; null when none does. */
export function cellWaitText(state: AppState, cell: Cell, tr: Tr): string | null {
  const waits = tr('Polecenie czeka w komórce, aż agent będzie mógł je przyjąć.');
  if (cell.startupPrompt !== undefined) return waits;
  const { items = [], paused } = cell.promptQueue ?? {};
  // Without signals of its CLI no prompt is sent by itself. One that such a CLI should start with is not marked as `auto`.
  if (items.length > 0 && !isCliId(getProfile(state, cell.profileId).cli)) {
    return tr('Ten agent nie zgłasza, kiedy jest gotowy, więc polecenie czeka w kolejce komórki. Kliknij tam „Wyślij teraz”.');
  }
  if (!items.some((item) => item.auto)) return null;
  return paused ? tr('Kolejka komórki jest {state}. Wznów ją w komórce, żeby wysłać polecenie.', { state: tr(PAUSE_LABEL[paused]) }) : waits;
}

function valueText(value: unknown, tr: Tr): string {
  if (typeof value === 'boolean') return tr(value ? 'Tak' : 'Nie');
  if (Array.isArray(value)) return value.map(String).join(', ');
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** What a step brought, a line for each answer; empty when it brought nothing. */
export function outputText(output: unknown, tr: Tr): string {
  if (output === undefined || output === null) return '';
  if (typeof output !== 'object' || Array.isArray(output)) return valueText(output, tr);
  // An optional answer that was not given is null.
  const answers = Object.entries(output).filter(([, value]) => value !== null);
  return answers.map(([name, value]) => `${name}: ${valueText(value, tr)}`).join('\n');
}

/** What an answer must be, in the words the agent reads (`expected` in `unimux-routines/src/outputs.rs`). */
export const EXPECTED: Readonly<Record<string, MessageKey>> = {
  'a text': 'tekst',
  'a number': 'liczba',
  'a whole number': 'liczba całkowita',
  'yes or no': 'tak albo nie',
  'a list: a, b, c (or [] for none)': 'lista: a, b, c (albo [], gdy nic nie ma)',
};
const ONE_OF = 'one of: ';

/** Why the answers of a step were not taken, a line for each (`check_answer`), in the language of the user; any other line stays as it is. */
export function answerProblems(note: string, tr: Tr): string {
  return note.split('\n').map((line) => {
    const [, name, missing, expected] = /^([^:]+): (missing, )?must be (.+)$/.exec(line) ?? [];
    if (!name) return line;
    const what = expected.startsWith(ONE_OF)
      ? tr('jedno z: {options}', { options: expected.slice(ONE_OF.length) })
      : Object.hasOwn(EXPECTED, expected) ? tr(EXPECTED[expected]) : expected;
    return tr(missing ? '{name}: brak odpowiedzi (oczekiwano: {what})' : '{name}: zła odpowiedź (oczekiwano: {what})', { name, what });
  }).join('\n');
}
