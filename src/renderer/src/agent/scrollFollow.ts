/** Where the message list stays while its rows change: at the end when the user is there, else at the row being read. */
import type { ChatRow } from './threadModel';

/** This close to the end counts as the bottom. */
export const AT_BOTTOM_SLACK_PX = 24;

export interface ScrollBox { scrollTop: number; scrollHeight: number; clientHeight: number }

export const pxToEnd = (box: ScrollBox): number => box.scrollHeight - box.clientHeight - box.scrollTop;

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

/**
 * The row being read: the first one in view, and how many px of it (or of the space above it) are scrolled away. Never the row of
 * the steps of a turn while another follows it: that one moves up when an older page brings more of the turn. Then `offset` is
 * negative.
 */
export interface ScrollAnchor { row: ChatRow; offset: number }

export function anchorAt(rows: readonly ChatRow[], heights: readonly number[], scrollTop: number): ScrollAnchor | null {
  if (rows.length === 0) return null;
  let index = 0;
  let offset = scrollTop;
  while (index < rows.length - 1 && offset >= heights[index]) offset -= heights[index++];
  while (index < rows.length - 1 && rows[index].kind === 'work') offset -= heights[index++];
  return { row: rows[index], offset };
}

/**
 * The index of `row` in changed rows, -1 when it is gone. A group of steps is named after its first entry, so one that got
 * older entries is found by its last entry, and one that was folded by the row that has it now. The row of a turn that is no
 * longer folded is found by the first of its steps.
 */
export function findRow(rows: readonly ChatRow[], row: ChatRow): number {
  const index = rows.findIndex((r) => r.key === row.key);
  if (index >= 0) return index;
  if (row.kind === 'work') {
    const ids = new Set(row.entryIds);
    return rows.findIndex((r) => r.entryIds.some((id) => ids.has(id)));
  }
  const last = row.entryIds[row.entryIds.length - 1];
  const own = rows.findIndex((r) => r.kind !== 'work' && r.entryIds.includes(last));
  return own >= 0 ? own : rows.findIndex((r) => r.entryIds.includes(last));
}

/** They tell of the work, and are no messages. */
const NO_MESSAGE: ReadonlySet<ChatRow['kind']> = new Set(['steps', 'work', 'stopped', 'helpers', 'results']);

/** The new messages after the row that was the last one before. */
export function appendedRows(before: readonly ChatRow[], after: readonly ChatRow[]): ChatRow[] {
  if (before.length === 0) return [];
  const last = findRow(after, before[before.length - 1]);
  if (last < 0) return [];
  const known = new Set(before.flatMap((row) => row.entryIds));
  return after.slice(last + 1).filter((row) => !NO_MESSAGE.has(row.kind) && !row.entryIds.some((id) => known.has(id)));
}

/** Those of the new messages, by their first entries, that still have a row of their own. A row that is not held (`hasNewer`) comes back. */
export function stillUnseen(unseen: readonly string[], rows: readonly ChatRow[], hasNewer: boolean): readonly string[] {
  if (unseen.length === 0) return unseen;
  const own = new Set(rows.flatMap((row) => (row.kind === 'work' ? [] : row.entryIds)));
  const folded = new Set(rows.flatMap((row) => (row.kind === 'work' ? row.entryIds : [])));
  return unseen.filter((id) => own.has(id) || hasNewer && !folded.has(id));
}

/** The turns whose steps have rows of their own in `before` and only the row of the turn in `after`, with those rows. Not one closed by hand. */
export function foldedTurns(before: readonly ChatRow[], after: readonly ChatRow[]): { turnId: string; rows: ChatRow[] }[] {
  const known = new Map(before.flatMap((row) => (row.work ? [[row.key, row] as const] : [])));
  const folded = after.filter((row) => row.work && !row.work.isOpen && !known.get(row.key)?.work!.isOpen && known.get(row.key)?.version !== row.version);
  return folded.flatMap(({ work, entryIds }) => {
    const ids = new Set(entryIds);
    // The end of the turn is in its row and has one of its own too.
    const rows = before.filter((row) => row.kind !== 'work' && row.kind !== 'stopped' && row.kind !== 'error' && row.entryIds.some((id) => ids.has(id)));
    return rows.length > 0 ? [{ turnId: work!.turnId, rows }] : [];
  });
}

/** The rows in view, `height` px from `anchor` on. */
export function rowsInView(rows: readonly ChatRow[], heights: readonly number[], anchor: ScrollAnchor, height: number): ChatRow[] {
  const at = findRow(rows, anchor.row);
  const seen: ChatRow[] = [];
  if (at < 0) return seen;
  for (let i = at, top = -anchor.offset; i < rows.length && top < height; top += heights[i++]) seen.push(rows[i]);
  return seen;
}

/**
 * Where `anchor`, one of `before`, is in changed rows. When it is gone, or only the row of its turn has it now, which may stand
 * far above, the nearest row beside it takes its place (`isBeside`). `null` when none is left.
 */
export function placeIn(rows: readonly ChatRow[], anchor: ScrollAnchor, before: readonly ChatRow[], heightOf: (row: ChatRow) => number): { index: number; offset: number; isBeside?: true } | null {
  const index = findRow(rows, anchor.row);
  if (index >= 0 && (rows[index].kind !== 'work' || anchor.row.kind === 'work')) return { index, offset: anchor.offset };
  const at = before.findIndex((row) => row.key === anchor.row.key);
  const own = new Map<string, number>();
  rows.forEach((row, i) => { if (row.kind !== 'work') for (const id of row.entryIds) if (!own.has(id)) own.set(id, i); });
  const works = new Set(rows.flatMap((row) => (row.work ? [row.key] : [])));
  const find = (row: ChatRow): number | undefined => {
    if (row.kind !== 'work') return own.get(row.entryIds[row.entryIds.length - 1]);
    // It moves over the older steps a page brings; but one that is gone left its steps.
    const id = works.has(row.key) ? undefined : row.entryIds.find((entry) => own.has(entry));
    return id === undefined ? undefined : own.get(id);
  };
  let above = anchor.offset;
  let below = anchor.offset;
  for (let d = 1; at >= 0 && (at + d < before.length || at - d >= 0); d++) {
    if (at + d < before.length) {
      below -= heightOf(before[at + d - 1]);
      const found = find(before[at + d]);
      if (found !== undefined) return { index: found, offset: below, isBeside: true };
    }
    if (at - d >= 0) {
      above += heightOf(before[at - d]);
      const found = find(before[at - d]);
      if (found !== undefined) return { index: found, offset: above, isBeside: true };
    }
  }
  return index >= 0 ? { index, offset: 0, isBeside: true } : null;
}
