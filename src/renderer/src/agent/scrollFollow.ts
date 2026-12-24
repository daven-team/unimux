/** Where the message list stays while its rows change: at the end when the user is there, else at the row being read. */
import type { ChatRow } from './threadModel';

/** This close to the end counts as the bottom. */
export const AT_BOTTOM_SLACK_PX = 24;

export interface ScrollBox { scrollTop: number; scrollHeight: number; clientHeight: number }

const pxToEnd = (box: ScrollBox): number => box.scrollHeight - box.clientHeight - box.scrollTop;

export function isAtBottom(box: ScrollBox): boolean {
  return pxToEnd(box) <= AT_BOTTOM_SLACK_PX;
}

/**
 * Whether the list follows its end after a scroll event; `lastTop` is where the list stood before it. Any move up stops
 * following, also within the slack: a slow scroll would otherwise be pulled back by every streamed frame. A list that got
 * shorter is moved up by the browser and ends exactly at its end.
 */
export function followsAfterScroll(box: ScrollBox, lastTop: number, following: boolean): boolean {
  if (box.scrollTop < lastTop && pxToEnd(box) > 1) return false;
  return following || isAtBottom(box);
}

/** What the list does about changed rows: goes to the end, stays and counts the new messages, or just stays. */
export function followDecision(atBottom: boolean, change: 'append' | 'grow' | 'prepend'): 'scroll' | 'badge' | 'keep' {
  if (atBottom) return 'scroll';
  return change === 'append' ? 'badge' : 'keep';
}

/** The scroll position that shows the same rows after rows of these heights were inserted above them. */
export function anchorAfterPrepend(scrollTop: number, insertedHeights: readonly number[]): number {
  return insertedHeights.reduce((sum, height) => sum + height, scrollTop);
}

/** The row being read: the first one in view, and how many px of it (or of the space above it) are scrolled away. */
export interface ScrollAnchor { row: ChatRow; offset: number }

export function anchorAt(rows: readonly ChatRow[], heights: readonly number[], scrollTop: number): ScrollAnchor | null {
  if (rows.length === 0) return null;
  let index = 0;
  let offset = scrollTop;
  while (index < rows.length - 1 && offset >= heights[index]) offset -= heights[index++];
  return { row: rows[index], offset };
}

/**
 * The index of `row` in changed rows, -1 when it is gone. A group of steps is named after its first entry, so one that got
 * older entries is found by its last entry, and one that was folded by the row that has it now.
 */
export function findRow(rows: readonly ChatRow[], row: ChatRow): number {
  const index = rows.findIndex((r) => r.key === row.key);
  if (index >= 0) return index;
  const last = row.entryIds[row.entryIds.length - 1];
  const own = rows.findIndex((r) => r.kind !== 'work' && r.entryIds.includes(last));
  return own >= 0 ? own : rows.findIndex((r) => r.entryIds.includes(last));
}

/** How many new messages follow the row that was the last one before; the footer of a turn is none, and so are its folded steps. */
export function appendedRows(before: readonly ChatRow[], after: readonly ChatRow[]): number {
  if (before.length === 0) return 0;
  const last = findRow(after, before[before.length - 1]);
  if (last < 0) return 0;
  const known = new Set(before.flatMap((row) => row.entryIds));
  return after.slice(last + 1).filter((row) => row.kind !== 'turnFooter' && row.kind !== 'work' && !row.entryIds.some((id) => known.has(id))).length;
}

/**
 * The turns that would take a row away from the user who reads at `anchor`: their steps were rows of their own in `before`, stand
 * in view, and are folded in `after`. `heights`: of `before`.
 */
export function foldedInView(before: readonly ChatRow[], after: readonly ChatRow[], heights: readonly number[], anchor: ScrollAnchor, height: number): string[] {
  const at = findRow(before, anchor.row);
  if (at < 0) return [];
  const known = new Set(before.map((row) => row.key));
  const seen = new Set<string>();
  for (let i = at, top = -anchor.offset; i < before.length && top < height; top += heights[i++]) before[i].entryIds.forEach((id) => seen.add(id));
  return after.flatMap(({ key, work, entryIds }) => (work && !work.isOpen && !known.has(key) && entryIds.some((id) => seen.has(id)) ? [work.turnId] : []));
}
