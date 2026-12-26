// The running time of a cell's turn in its header ("3:12"), the only word of work. Only this span re-renders on the clock's
// tick, and only while the turn runs: a paused or finished turn shows nothing here and holds no clock (renderer/turnTimer.ts).
import { useEffect } from 'react';
import { formatElapsed, turnRunning } from '../../../shared/turnTimer';
import { holdTurnClock, useTurnClock, useTurns } from '../turnTimer';

/** A short turn is over before its time says anything. */
const QUIET_MS = 10_000;

export function TurnTime({ cellId }: { cellId: string }) {
  const since = useTurns((st) => (turnRunning(st.marks[cellId]) ? st.marks[cellId].since : undefined));
  return since === undefined ? null : <RunningTime since={since} />;
}

function RunningTime({ since }: { since: number }) {
  useEffect(() => holdTurnClock(), []);
  // The clock may be a tick behind a turn that just started: that is no time yet.
  const elapsed = useTurnClock((st) => st.now) - since;
  return elapsed < QUIET_MS ? null : <span data-testid="cell-turn-time" className="cell-turn-time">{formatElapsed(elapsed)}</span>;
}
