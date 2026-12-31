// "One large, the rest beside it" (1.3.1): how a grid is drawn while one of its cells is the large one. The grid itself, its
// order and its sizes stay as they are: this is only a way to look at it.
import { readingOrder, type Area, type GridLayout, type Rect } from './layout';

/** So many cells stand in one column beside the large one. */
const PER_COLUMN = 5;
/** The large cell's part of the width beside one, two, three or four columns. */
const SHARES = [0.68, 0.6, 0.52, 0.46];

/** The place of each cell while cell `large` has most of the grid; the others keep their reading order, from the top down. */
export function spotlightRects(layout: GridLayout, large: number): Rect[] {
  const rest = readingOrder(layout).filter((index) => index !== large);
  if (!rest.length) return layout.areas.map(() => ({ x0: 0, y0: 0, x1: 1, y1: 1 }));
  const columns = Math.min(SHARES.length, Math.ceil(rest.length / PER_COLUMN));
  const share = SHARES[columns - 1];
  const width = (1 - share) / columns;
  const rects: Rect[] = [];
  rects[large] = { x0: 0, y0: 0, x1: share, y1: 1 };
  for (let column = 0; column < columns; column++) {
    // The first columns take what does not come out even.
    const from = Math.ceil((column * rest.length) / columns);
    const cells = rest.slice(from, Math.ceil(((column + 1) * rest.length) / columns));
    const x0 = share + column * width;
    cells.forEach((index, row) => { rects[index] = { x0, y0: row / cells.length, x1: column === columns - 1 ? 1 : x0 + width, y1: (row + 1) / cells.length }; });
  }
  return rects;
}

/** The same as areas, for the way from a cell to its neighbour. */
export const spotlightAreas = (layout: GridLayout, large: number): Area[] =>
  spotlightRects(layout, large).map(({ x0, y0, x1, y1 }) => ({ col: x0, row: y0, colSpan: x1 - x0, rowSpan: y1 - y0 }));
