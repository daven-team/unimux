/** Which of the requests of a thread that wait is on screen, and how far the user is with them ("2 z 3"). */

export interface Waiting {
  id: string;
  /** The agent waits for the answer. An open question holds nobody up. */
  blocks: boolean;
}

export interface Batch {
  /** In the order they are shown: what holds the agent up goes before an open question. */
  waiting: readonly Waiting[];
  shown: string | null;
  /** How many of the batch are settled, by the user or elsewhere. */
  settled: number;
}

export const NO_BATCH: Batch = { waiting: [], shown: null, settled: 0 };

const isBlocked = (waiting: readonly Waiting[]): boolean => waiting.some((w) => w.blocks);

/**
 * The batch once `all` wait. What is on screen stays while it waits; when it is settled, the next one comes, and those the
 * user skipped after the last one. A request takes the place of an open question, unless the user is at it (`isAtShown`).
 */
export function batchWith(before: Batch, all: readonly Waiting[], isAtShown: boolean): Batch {
  const waiting = [...all.filter((w) => w.blocks), ...all.filter((w) => !w.blocks)];
  const placeBefore = (id: string): number => before.waiting.findIndex((w) => w.id === id);
  const left = waiting.filter((w) => placeBefore(w.id) >= 0);
  // An open question may wait for days: what comes while only such ones wait is a new batch.
  const startsOver = waiting.length === 0 || (left.length < waiting.length && !isBlocked(left));
  const settled = startsOver ? 0 : before.settled + before.waiting.length - left.length;

  const stays = waiting.find((w) => w.id === before.shown);
  if (stays && (stays.blocks || isAtShown || isBlocked(before.waiting) || !isBlocked(waiting))) return { waiting, shown: stays.id, settled };
  const pool = isBlocked(waiting) ? waiting.filter((w) => w.blocks) : waiting;
  const gone = placeBefore(before.shown ?? '');
  const next = pool.find((w) => placeBefore(w.id) < 0 || placeBefore(w.id) > gone) ?? pool[0];
  return { waiting, shown: next?.id ?? null, settled };
}

/** The one before (-1) or after (1) what is on screen, in a circle. */
export function paged(batch: Batch, step: 1 | -1): Batch {
  const { waiting, shown } = batch;
  const at = waiting.findIndex((w) => w.id === shown);
  return { ...batch, shown: waiting.at((at + step) % waiting.length)?.id ?? null };
}

export interface Place {
  n: number;
  total: number;
}

/** The place of what is on screen in its batch; `null` while it is the only one. */
export function placeOf({ waiting, shown, settled }: Batch): Place | null {
  const total = settled + waiting.length;
  return total > 1 && shown !== null ? { n: settled + waiting.findIndex((w) => w.id === shown) + 1, total } : null;
}
