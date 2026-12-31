/** What the dialog "Przebieg" shows of a trace: its rows, the ticks of its axis, and how a row is read aloud. */
import type { TraceKind, TraceStep, TurnTrace } from '../../../../shared/chatTrace';
import type { MessageKey } from '../../../../shared/i18n';
import type { IconName } from '../../ui/types';
import { formatDuration } from '../chatText';

export type TraceView = 'all' | 'slowest' | 'failed';

/** So many rows has the list of the longest steps. */
const LONGEST = 10;

const LOOKS: Record<TraceKind, { icon: IconName; word: MessageKey }> = {
  thinking: { icon: 'sparkle', word: 'Myślenie' },
  answer: { icon: 'chat', word: 'Odpowiedź' },
  tool: { icon: 'terminal', word: 'Narzędzie' },
  waiting: { icon: 'hand', word: 'Czekanie na Twoją zgodę' },
  agent: { icon: 'agent', word: 'Inny agent' },
  model: { icon: 'clock', word: 'Model (szacunek)' },
};

/** The turn itself ended with an error: no step of its own. */
const isFailure = ({ kind, failed }: TraceStep): boolean => kind === 'model' && failed === true;

export const lookOf = (step: TraceStep): { icon: IconName; word: MessageKey } => (isFailure(step) ? { icon: 'warning', word: 'Błąd' } : LOOKS[step.kind]);

/** The end of the axis: of a turn that runs, the time it was read at. */
export const endOf = ({ endedAt, steps, startedAt }: TurnTrace, now: number): number =>
  endedAt ?? Math.max(now, startedAt, ...steps.map((step) => step.endedAt ?? step.startedAt));

export const tookMs = (step: TraceStep, end: number): number => Math.max(0, (step.endedAt ?? end) - step.startedAt);

export function rowsOfTrace(trace: TurnTrace, view: TraceView, search: string, end: number, tr: (key: MessageKey) => string): TraceStep[] {
  const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const found = trace.steps.filter((step) => {
    const text = `${tr(lookOf(step).word)} ${step.label} ${step.error ?? ''}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
  if (view === 'failed') return found.filter((step) => step.failed);
  if (view === 'slowest') return found.sort((a, b) => tookMs(b, end) - tookMs(a, end)).slice(0, LONGEST);
  return found;
}

const STEPS_MS = [100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000];

/** Round times on an axis of `length` ms, at most `most` of them, without its start. */
export function ticksOf(length: number, most: number): { at: number; label: string }[] {
  if (length <= 0) return [];
  const step = STEPS_MS.find((ms) => length / ms <= most) ?? Math.ceil(length / most / 3_600_000) * 3_600_000;
  const ticks = [];
  for (let at = step; at < length; at += step) ticks.push({ at, label: step < 1000 ? `${(at / 1000).toFixed(1)} s` : formatDuration(at) });
  return ticks;
}

/** "Polecenie npm test, 12 s, błąd". */
export function spokenRow(step: TraceStep, trace: TurnTrace, end: number, tr: (key: MessageKey) => string): string {
  const what = [tr(lookOf(step).word), step.label].filter(Boolean).join(' ');
  return [
    what,
    ...(isFailure(step) ? [] : [formatDuration(tookMs(step, end))]),
    ...(step.endedAt === null ? [tr('trwa')] : []),
    ...(step.failed && !isFailure(step) ? [tr('błąd')] : []),
    ...(step.error ? [step.error] : []),
    ...(step.id === trace.slowest ? [tr('Najdłużej')] : []),
  ].join(', ');
}
