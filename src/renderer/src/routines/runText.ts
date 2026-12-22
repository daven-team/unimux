/** How the runs of routines and workflows are shown. */
import type { MessageKey } from '../../../shared/i18n';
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
