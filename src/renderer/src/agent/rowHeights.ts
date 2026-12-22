/** The heights of the message list's rows: measured when a row is drawn, estimated by its kind before that. */
import type { ChatRow, RowKind } from './threadModel';

const ESTIMATES: Partial<Record<RowKind, number>> = {
  user: 56, assistant: 96, steps: 36, command: 120, fileChange: 96, approval: 160, question: 200, turnFooter: 28,
};
const OTHER_ESTIMATE = 48;

export function estimateRowHeight(kind: RowKind): number {
  return ESTIMATES[kind] ?? OTHER_ESTIMATE;
}

/** Smaller differences come from rounding and are no change. */
const SAME_PX = 0.1;

export class RowHeightCache {
  /** By row key; only the version measured last, as a streaming row gets a new one with every frame. */
  private readonly heights = new Map<string, { version: number; px: number }>();
  private width = 0;

  constructor(private readonly estimate: (kind: RowKind) => number) {}

  /** The measured height of this version of the row, else the estimate. */
  height(row: ChatRow): number {
    const known = this.heights.get(row.key);
    return known?.version === row.version ? known.px : this.estimate(row.kind);
  }

  /**
   * The height to lay the row out with before this version of it is measured: that of the version before. With the estimate
   * a long message would shrink and grow back on every frame it streams, and rows far above it would be drawn for nothing.
   */
  expected(row: ChatRow): number {
    return this.heights.get(row.key)?.px ?? this.estimate(row.kind);
  }

  /** Stores a height; true when it is not the expected one, so the list has to be laid out again. */
  measured(row: ChatRow, px: number): boolean {
    const changed = Math.abs(px - this.expected(row)) > SAME_PX;
    this.heights.set(row.key, { version: row.version, px });
    return changed;
  }

  /** Another width wraps the text anew: every height is forgotten. */
  setWidth(px: number): void {
    if (Math.abs(px - this.width) <= 1) return;
    this.width = px;
    this.heights.clear();
  }
}
