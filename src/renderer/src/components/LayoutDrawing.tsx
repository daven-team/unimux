/** A small drawing of a grid: one tile per cell, where the cell will be. */
import type { GridLayout } from '../../../shared/layout';

const WIDTH = 48;
const HEIGHT = 32;
const GAP = 3;

export function LayoutDrawing({ layout, width = WIDTH }: { layout: GridLayout; width?: number }) {
  const col = (WIDTH + GAP) / layout.cols;
  const row = (HEIGHT + GAP) / layout.rows;
  return (
    <svg className="layout-drawing" width={width} height={(width * HEIGHT) / WIDTH} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true" focusable="false">
      {layout.areas.map((area, i) => (
        <rect key={i} x={area.col * col} y={area.row * row} width={area.colSpan * col - GAP} height={area.rowSpan * row - GAP} rx={2.5} />
      ))}
    </svg>
  );
}
