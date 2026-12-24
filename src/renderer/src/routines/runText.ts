/** How the runs of routines and workflows are shown. */
import { isCliId } from '../../../shared/cliStatus';
import type { MessageKey } from '../../../shared/i18n';
import { PAUSE_LABEL } from '../../../shared/promptQueue';
import { getProfile } from '../../../shared/state';
import type { AppState, Cell } from '../../../shared/types';
import type { WorkflowRunState, WorkflowRunStatus, WorkflowStepRecord } from '../../../shared/workflows';
import type { tr as translator } from '../i18n';
import type { Tone } from '../ui/types';

type Tr = typeof translator;

export const runTime = (at: number, language: string): string =>
  new Date(at).toLocaleString(language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** As for threads and cells: the warning tone works, the accent needs the user; what waits by itself has none. */
type Look = { text: MessageKey; tone: Tone };

export const WORKFLOW_RUN_LOOK: Readonly<Record<WorkflowRunStatus, Look>> = {
  running: { text: 'W toku', tone: 'warning' },
  waitingTurn: { text: 'Agent pracuje', tone: 'warning' },
  waitingApproval: { text: 'Czeka na Ciebie', tone: 'accent' },
  completed: { text: 'Zakończono', tone: 'ok' },
  stopped: { text: 'Zatrzymano', tone: 'neutral' },
  failed: { text: 'Nie powiodło się', tone: 'danger' },
  cancelled: { text: 'Anulowano', tone: 'neutral' },
};

const WAITS_LOOK: Readonly<Record<NonNullable<WorkflowRunState['waitsFor']>['kind'], Look>> = {
  pauseEnd: { text: 'Czeka na koniec pauzy automatyzacji', tone: 'neutral' },
  limitReset: { text: 'Czeka na reset limitu', tone: 'neutral' },
};

export const runLook = ({ status, waitsFor }: WorkflowRunState): Look => (waitsFor && WAITS_LOOK[waitsFor.kind]) ?? WORKFLOW_RUN_LOOK[status];

/** A step the run did not come to is `pending` while the run may still come to it, then `skipped`. */
export const STEP_LOOK: Readonly<Record<WorkflowStepRecord['status'] | 'pending' | 'skipped', Look>> = {
  running: { text: 'W toku', tone: 'warning' },
  completed: { text: 'Zakończono', tone: 'ok' },
  failed: { text: 'Nie powiodło się', tone: 'danger' },
  rejected: { text: 'Odrzucono', tone: 'neutral' },
  cancelled: { text: 'Anulowano', tone: 'neutral' },
  pending: { text: 'Oczekuje', tone: 'neutral' },
  skipped: { text: 'Pominięto', tone: 'neutral' },
};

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
