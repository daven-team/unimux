// Row math of a list whose rows all have the same height: which rows to render for a scroll position.

/** Rows [start, end) to render. */
export interface RowWindow { start: number; end: number }

/**
 * The rows visible in a viewport of `viewport` px scrolled to `scrollTop` px (relative to the first row), plus `overscan`
 * rows on each side so a fast scroll does not show gaps.
 */
export function rowWindow(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan = 10): RowWindow {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0 };
  const first = Math.min(count, Math.floor(Math.max(0, scrollTop) / rowHeight));
  const shown = Math.ceil(Math.max(0, viewport) / rowHeight) + 1;
  return { start: Math.max(0, first - overscan), end: Math.min(count, first + shown + overscan) };
}

/** A gap of skipped rows (rendered as one spacer) or a row to render. */
export type RowSlot = { kind: 'gap'; rows: number } | { kind: 'row'; index: number };

/**
 * The slots of a windowed list: the window, plus rows that must stay rendered outside it (the focused one keeps the
 * keyboard focus when it scrolls away), with the skipped rows between them as gaps.
 */
export function rowSlots(window: RowWindow, count: number, keep: readonly number[] = []): RowSlot[] {
  const indexes = new Set<number>();
  for (let i = Math.max(0, window.start); i < Math.min(count, window.end); i++) indexes.add(i);
  for (const i of keep) if (i >= 0 && i < count) indexes.add(i);
  const sorted = [...indexes].sort((a, b) => a - b);
  const out: RowSlot[] = [];
  let next = 0;
  for (const index of sorted) {
    if (index > next) out.push({ kind: 'gap', rows: index - next });
    out.push({ kind: 'row', index });
    next = index + 1;
  }
  if (count > next) out.push({ kind: 'gap', rows: count - next });
  return out;
}

/** The rows to render of a list whose rows differ in height, and the space of the skipped ones above and below them. */
export interface VariableRowWindow extends RowWindow { padTop: number; padBottom: number }

/** How many of the ascending `values` pass `test`; those that pass come first. */
function countWhile(values: Float64Array, test: (value: number) => boolean): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (test(values[middle])) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * `rowWindow` for rows of different `heights`: those with a part between `scrollTop` and `scrollTop + viewport`, plus
 * `overscan` rows on each side.
 */
export function variableRowWindow(scrollTop: number, viewport: number, heights: readonly number[], overscan = 6): VariableRowWindow {
  const count = heights.length;
  if (count === 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  // tops[i]: where row i starts; tops[count]: the height of all rows.
  const tops = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) tops[i + 1] = tops[i] + heights[i];
  const top = Math.max(0, scrollTop);
  const first = countWhile(tops, (at) => at <= top) - 1;
  const after = Math.min(count, countWhile(tops, (at) => at < top + Math.max(0, viewport)));
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, Math.max(first, after) + overscan);
  return { start, end, padTop: tops[start], padBottom: tops[count] - tops[end] };
}
