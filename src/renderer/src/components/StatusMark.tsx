import { ATTENTION_KINDS, LIMIT_CODES, waitState, type WaitKind } from '../../../shared/waiting';
import { MARK_BOX, MARK_PARTS, markOf, type AppState, type MarkKind, type MarkPart } from '../../../shared/stateMarks';
import { cx } from '../ui/cx';

/**
 * The one drawing of a state wherever it shows (stateMarks.ts): a turning arc for work, a disc with "!", a check, a cross or
 * the hands of a clock. Each has its own shape, so they read apart without the colour too. A cell also has a ring for a
 * process that ended and a dashed one for an agent of the team that never started.
 */
export type StatusKind = MarkKind | 'exited' | 'idle';

const CELL_PARTS: Readonly<Record<Exclude<StatusKind, MarkKind>, readonly MarkPart[]>> = {
  exited: [{ d: 'M1.4 6a4.6 4.6 0 1 1 9.2 0a4.6 4.6 0 1 1 -9.2 0Z', line: 1.6 }],
  idle: [{ d: 'M1.4 6a4.6 4.6 0 1 1 9.2 0a4.6 4.6 0 1 1 -9.2 0Z', line: 1.6, isFaint: true }],
};

/** The kind of a cell's status for the mark; `failure` is the code of a turn that ended with an error. */
export function statusKind(status: string, error: boolean, detailKind?: string, failure?: string): StatusKind {
  const state = cellState(status, error, detailKind, failure);
  return (state && markOf(state, 'cell')) ?? (status === 'exited' ? 'exited' : 'idle');
}

function cellState(status: string, error: boolean, detailKind?: string, failure?: string): AppState | null {
  if (status === 'waiting' && failure !== undefined && LIMIT_CODES.has(failure)) return 'limit';
  if (error) return 'failed';
  if (status === 'working') return 'working';
  if (status !== 'waiting') return null;
  return ATTENTION_KINDS.has(detailKind as WaitKind) ? waitState(detailKind as WaitKind) : 'done';
}

export interface StatusMarkProps {
  kind: StatusKind;
  /** Places it (the badges, the header, the corner of a face). */
  className?: string;
  /** What it means, where no text beside it says so. */
  label?: string;
}

export function StatusMark({ kind, className, label }: StatusMarkProps) {
  const parts = kind === 'exited' || kind === 'idle' ? CELL_PARTS[kind] : MARK_PARTS[kind];
  const about = label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true as const };
  return (
    <span data-testid="state-mark" data-state={kind} className={cx('smark', kind, className)} {...about}>
      <svg viewBox={`0 0 ${MARK_BOX} ${MARK_BOX}`} width="100%" height="100%">
        {parts.map(({ d, line, ink, isFaint }, i) => (
          <path key={i} d={d} className={cx(line ? 'smark__line' : undefined, ink && 'smark__ink', isFaint && 'smark__faint') || undefined} strokeWidth={line} />
        ))}
      </svg>
    </span>
  );
}
