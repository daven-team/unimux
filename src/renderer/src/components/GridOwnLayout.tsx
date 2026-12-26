/** A layout of one's own in the window of a new grid: any size, rows of different lengths, cells made one. */
import { useState } from 'react';
import { createLayout, layoutFromRows, MAX_COLS, MAX_ROWS, mergeRect, rowCountsOf, unmergeAll, type GridLayout } from '../../../shared/layout';
import { useI18n } from '../i18n';
import { Button, IconButton, NumberField } from '../ui';

const ROWS = Array.from({ length: MAX_ROWS }, (_, i) => i);
const COLS = Array.from({ length: MAX_COLS }, (_, i) => i);

/** One cell in the place of the marked ones. */
function merged(layout: GridLayout, marked: ReadonlySet<number>): GridLayout {
  const areas = [...marked].map((i) => layout.areas[i]);
  const col = Math.min(...areas.map((a) => a.col));
  const row = Math.min(...areas.map((a) => a.row));
  return mergeRect(layout, {
    col, row,
    colSpan: Math.max(...areas.map((a) => a.col + a.colSpan)) - col,
    rowSpan: Math.max(...areas.map((a) => a.row + a.rowSpan)) - row,
  });
}

export interface GridOwnLayoutProps {
  layout: GridLayout;
  onChange(layout: GridLayout): void;
}

/** Right under the preview, where the cells are marked: what can be done with them. `hintId`: of the sentence that says what the marks are for. */
export function GridMergeBar({ layout, marked, hintId, onChange }: GridOwnLayoutProps & { marked: ReadonlySet<number>; hintId: string }) {
  const { tr } = useI18n();
  const split = unmergeAll(layout);
  const canMerge = marked.size >= 2;
  return (
    <div className="grid-own-merge">
      <Button size="sm" testId="dialog-grid-merge" disabled={!canMerge} onClick={() => onChange(merged(layout, marked))}>{tr('Scal')}</Button>
      {split.areas.length > layout.areas.length && <Button size="sm" testId="dialog-grid-split" onClick={() => onChange(split)}>{tr('Rozdziel')}</Button>}
      {!canMerge && <span id={hintId} className="grid-dialog-label">{tr('Zaznacz komórki, które mają być jedną')}</span>}
    </div>
  );
}

export function GridOwnLayout({ layout, onChange }: GridOwnLayoutProps) {
  const { tr } = useI18n();
  const [hover, setHover] = useState<{ cols: number; rows: number } | null>(null);
  const rows = rowCountsOf(layout);
  const even = layout.rowCounts ? { cols: 0, rows: 0 } : { cols: layout.cols, rows: layout.rows };
  const lit = hover ?? even;
  const setRow = (index: number, count: number) => onChange(layoutFromRows(rows.map((now, i) => (i === index ? count : now))));
  return (
    <div className="grid-own">
      {/* A shortcut for the pointer: the rows beside it do the same from the keyboard. */}
      <div className="grid-own-picker" data-testid="dialog-grid-picker" aria-hidden="true" onMouseLeave={() => setHover(null)}>
        {ROWS.flatMap((row) => COLS.map((col) => (
          <div key={`${col}-${row}`} data-on={col < lit.cols && row < lit.rows ? '' : undefined}
            onMouseEnter={() => setHover({ cols: col + 1, rows: row + 1 })} onClick={() => onChange(createLayout(col + 1, row + 1))} />
        )))}
      </div>
      <div className="grid-own-rows">
        {rows.map((count, i) => {
          const label = tr('Rząd {number}', { number: i + 1 });
          return (
            <div key={i} className="grid-own-row" data-testid="dialog-grid-row">
              <span>{label}</span>
              <IconButton size="sm" icon="minus" label={tr('{row}: mniej komórek', { row: label })} disabled={count <= 1} onClick={() => setRow(i, count - 1)} />
              <NumberField size="sm" testId="dialog-grid-row-count" aria-label={label} value={count} min={1} max={MAX_COLS} onChange={(next) => setRow(i, next)} />
              <IconButton size="sm" icon="plus" label={tr('{row}: więcej komórek', { row: label })} disabled={count >= MAX_COLS} onClick={() => setRow(i, count + 1)} />
              {rows.length > 1 && <IconButton size="sm" icon="close" label={`${tr('Usuń rząd')}: ${label}`} onClick={() => onChange(layoutFromRows(rows.filter((_, j) => j !== i)))} />}
            </div>
          );
        })}
        {rows.length < MAX_ROWS && <Button size="sm" icon="plus" testId="dialog-grid-row-add" onClick={() => onChange(layoutFromRows([...rows, rows[rows.length - 1] ?? 1]))}>{tr('Dodaj rząd')}</Button>}
      </div>
    </div>
  );
}
