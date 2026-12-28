// The geometry of the grid of cards, without the DOM: its steps, the smallest size of each kind of card and what a drag means.
import { CARD_SPAN_MAX, type CardBody, type CardSpan } from '../../../shared/dashboard';
import { parseChart } from '../../../shared/chartFormat';

/** The height of a row and the gap between two cards (dashboard.css). */
export const ROW_PX = 136;
export const GAP_PX = 16;

/** The grid as it is shown: 4 columns, 2 or 1 on a narrow page; the steps hold the gap after a column or a row. */
export type GridSteps = { columns: number; x: number; y: number };
export type Point = { x: number; y: number };
export type Box = { left: number; top: number; width: number; height: number };

export const gridSteps = (width: number, columns: number): GridSteps => ({ columns, x: (width + GAP_PX) / columns, y: ROW_PX + GAP_PX });

const clamp = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));

/** Whether a body can still be read at this size: a single field holds one value, a short text, a donut or two numbers. */
export function fitsBody(body: CardBody, { cols, rows }: CardSpan): boolean {
  switch (body.kind) {
    case 'table': return rows >= 2;
    case 'numbers': return body.items.length <= 2 || cols + rows > 2;
    case 'chart': {
      if (cols + rows > 2) return true;
      const parsed = parseChart(body.source);
      return parsed.ok && parsed.spec.type === 'donut';
    }
    default: return true;
  }
}

/**
 * The size asked for, or one more row or column of what the card has `now` when the body could not be read otherwise. A card an
 * agent made too small already takes any size.
 */
export function fitSpan(body: CardBody, asked: CardSpan, now: CardSpan): CardSpan {
  if (fitsBody(body, asked) || !fitsBody(body, now)) return asked;
  const taller = { cols: asked.cols, rows: asked.rows + 1 };
  if (now.rows > asked.rows && fitsBody(body, taller)) return taller;
  const wider = { cols: asked.cols + 1, rows: asked.rows };
  return now.cols > asked.cols && fitsBody(body, wider) ? wider : now;
}

/** The columns a card is shown with; it may have more than a narrow page shows. */
export const shownCols = (cols: number, columns: number): number => Math.min(cols, columns);

/** The columns to keep when a card is shown with `shown` of them: its own when nothing changed on a narrow page. */
export const keptCols = (shown: number, now: number, columns: number): number => (shown === shownCols(now, columns) ? now : shown);

/** The size a card of this width and height snaps to. `room` is how many columns there are from its left edge. */
export function snapSpan(width: number, height: number, room: number, steps: GridSteps): CardSpan {
  return {
    cols: clamp(Math.round((width + GAP_PX) / steps.x), 1, room),
    rows: clamp(Math.round((height + GAP_PX) / steps.y), 1, CARD_SPAN_MAX),
  };
}

/** Holds the dragged corner within half a step of the size it snaps to, so that a card never runs far from what it becomes. */
export function heldSize(width: number, height: number, span: CardSpan, room: number, steps: GridSteps): { width: number; height: number } {
  const w = span.cols * steps.x - GAP_PX;
  const h = span.rows * steps.y - GAP_PX;
  return {
    width: clamp(width, w - steps.x / 2, Math.min(w + steps.x / 2, room * steps.x - GAP_PX)),
    height: clamp(height, h - steps.y / 2, Math.min(h + steps.y / 2, CARD_SPAN_MAX * steps.y - GAP_PX)),
  };
}

/** The card at a point of the grid; the end of the list past the last card, null over a gap or a hole. */
export function cardAt(order: readonly string[], boxes: ReadonlyMap<string, Box>, at: Point): string | 'end' | null {
  for (const id of order) {
    const box = boxes.get(id);
    if (box && at.x >= box.left && at.x < box.left + box.width && at.y >= box.top && at.y < box.top + box.height) return id;
  }
  // The last card of the list may fill a hole higher up.
  const last = [...boxes.values()].reduce<Box | null>((a, b) => (!a || b.top + b.height > a.top + a.height || (b.top + b.height === a.top + a.height && b.left > a.left) ? b : a), null);
  if (!last) return null;
  const isPast = at.y >= last.top + last.height || (at.y >= last.top && at.x >= last.left + last.width);
  return isPast ? 'end' : null;
}

/** The order with a card put in the place of another one, or at the end; the ones between them move up. */
export function placedAt(order: readonly string[], id: string, over: string | 'end'): string[] {
  const rest = order.filter((other) => other !== id);
  const to = over === 'end' ? rest.length : order.indexOf(over);
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}
