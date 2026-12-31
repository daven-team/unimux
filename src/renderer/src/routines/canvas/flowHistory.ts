/** The steps back and forth while a flow is open. */
export interface History<T> { past: readonly T[]; now: T; future: readonly T[]; group: string | null; at: number }

const KEPT = 100;
/** Letters typed into one field without a longer rest are one step back. */
const TOGETHER_MS = 1200;

export const started = <T>(now: T): History<T> => ({ past: [], now, future: [], group: null, at: 0 });

/** `group`: changes of the same one that follow each other closely are one step. */
export function record<T>(history: History<T>, now: T, group: string | null, at: number): History<T> {
  if (now === history.now) return history;
  const goesOn = group !== null && group === history.group && at - history.at < TOGETHER_MS;
  return { past: goesOn ? history.past : [...history.past, history.now].slice(-KEPT), now, future: [], group, at };
}

export function undo<T>(history: History<T>): History<T> {
  const now = history.past.at(-1);
  return now === undefined ? history : { past: history.past.slice(0, -1), now, future: [history.now, ...history.future], group: null, at: 0 };
}

export function redo<T>(history: History<T>): History<T> {
  const [now, ...future] = history.future;
  return now === undefined ? history : { past: [...history.past, history.now], now, future, group: null, at: 0 };
}
