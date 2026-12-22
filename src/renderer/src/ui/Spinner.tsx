// Busy feedback: a refresh arrow that turns while work runs, a small busy ring, and the hook that keeps either visible long
// enough to be seen. Every spinner turns with the one `mc-spin` animation (Spinner.css: one turn a second in 60 steps, a
// compositor-only transform) that shared/spinSync.ts puts on one phase per window, and it exists only while shown.
import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import type { CommonProps } from './types';
import { cx } from './cx';
import './Spinner.css';

/** Stays true for at least `minMs` after `busy` turns on, so quick actions still show visible feedback. */
export function useHoldBusy(busy: boolean, minMs = 700): boolean {
  const [held, setHeld] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (busy) { since.current = Date.now(); setHeld(true); return; }
    const left = since.current + minMs - Date.now();
    if (left <= 0) { setHeld(false); return; }
    const timer = setTimeout(() => setHeld(false), left);
    return () => clearTimeout(timer);
  }, [busy, minMs]);
  return busy || held;
}

/**
 * A refresh arrow that turns smoothly while `spinning` (the rotation exists only while it spins, so an idle button costs
 * nothing). Static with reduced motion.
 */
export function RefreshIcon({ spinning }: { spinning: boolean }) {
  return <span data-testid="refresh-icon" data-state={spinning ? 'spinning' : undefined} className={cx('ui-refresh-icon', spinning && 'is-spinning')} aria-hidden><Icon name="refresh" size={12} /></span>;
}

/** A small busy ring (`className` sizes it: width, height and the border) that turns smoothly while it is shown. */
export function BusyRing({ className }: { className: string }) {
  return <span data-testid="busy-ring" className={cx('ui-busy-ring', className)} aria-hidden="true" />;
}

export type SpinnerProps = CommonProps & {
  /** Pixel size of the ring (14 by default). */
  size?: 12 | 14 | 16 | 20;
  /** An accessible name ("Wczytywanie…"); without it the ring is decoration next to a text that says what runs. */
  label?: string;
};

/** A busy ring in the current text colour, for a wait without a refresh arrow (a loading row, a connecting panel). */
export function Spinner({ size = 14, label, testId, className }: SpinnerProps) {
  return (
    <span
      className={cx('ui-busy-ring', 'ui-spinner', `ui-spinner--${size}`, className)}
      data-testid={testId}
      {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true as const })}
    />
  );
}
