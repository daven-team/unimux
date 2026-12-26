// The data grid of table and query result tabs (1.0.0): a sticky header with the types, a narrow column that marks what is
// changed, a key that stays in place while the table scrolls sideways (1.3.0), and windowing of rows and columns (wide tables
// with hundreds of columns stay light). Cells select with the mouse or the keyboard, copy as
// TSV / CSV / JSON, and, where the owner allows it, edit inline with an input for the column's kind (NULL is its own choice).
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { DbSort, DbValue, DbValueKind } from '../../../../shared/db';
import { isTruncated } from '../../../../shared/db';
import { formatDbValue, isNumericKind, rowsToCsv, rowsToJson, rowsToTsv } from '../../../../shared/dbSql';
import { cellCommit, clampColumnWidth, columnWindow, defaultColumnWidth, inRange, moveCell, rangeOf, type CellPos, type CellRange } from '../../../../shared/dbTabs';
import { rowWindow } from '../../../../shared/virtualRows';
import { useI18n } from '../../i18n';
import { openMenu } from '../../ui/ContextMenu';
import type { MenuItem } from '../../ui/types';
import { Button, Icon } from '../../ui';
import { ROW_H as ROW } from '../../theme/tokens';

export interface GridColumn { name: string; typeName: string; kind: DbValueKind; key?: boolean }
/** A cell as the grid shows it: undefined = DEFAULT (a new row's untouched cell). */
export interface GridCell { value: DbValue | undefined; changed?: boolean }
export type RowState = 'deleted' | 'inserted' | 'changed' | 'conflict' | null;

export interface DbGridProps {
  columns: readonly GridColumn[];
  rowCount: number;
  cell(row: number, col: number): GridCell;
  rowState?(row: number): RowState;
  /** The first row's number (paging). */
  firstNumber?: number;
  sort?: readonly DbSort[];
  onSort?(column: string, add: boolean): void;
  canEdit?(row: number, col: number): boolean;
  onEdit?(row: number, col: number, value: string | null): void;
  /** Opens the value viewer (JSON, long text). */
  onOpenValue?(row: number, col: number, isByKey?: boolean): void;
  /** Extra context menu items for the selected rows. */
  menuItems?(rows: number[], range: CellRange): MenuItem[];
  onDeleteKey?(rows: number[]): void;
  /** Scrolls to a row and puts the cursor on it (a new row); `seq` changes for each request. */
  reveal?: { row: number; seq: number } | null;
  /** Changes scroll back to the top (a new page). */
  resetKey?: unknown;
  widths?: Record<string, number>;
  onWidths?(widths: Record<string, number>): void;
  label: string;
  /** What stands in the middle when there are no rows ("Brak wierszy" by default). */
  empty?: ReactNode;
  /** Rows are being read: the ones shown stay, and after a moment a light runs under the head. */
  isReading?: boolean;
}

/** The head with the space under it. */
const HEAD = 32;
/** The space at both ends of a row, and where the first column starts: after it and the column of marks. */
const EDGE = 8;
const RN = EDGE + 24;
/** The columns drawn while not even their names are known. */
const UNKNOWN: readonly number[] = [80, 160, 220, 140, 120];
const READING_ROWS = 12;
const STATE_ICON = { inserted: 'plus', deleted: 'minus', conflict: 'danger' } as const;

const cellText = (v: DbValue | undefined, kind: DbValueKind): string => {
  if (v === undefined) return '';
  const t = formatDbValue(v, kind);
  return t === null ? '' : (isTruncated(v!) ? `${t}…` : t).replace(/[\r\n\t]+/g, ' ').slice(0, 2000);
};

/** The inline editor of one cell: typed text or NULL; Enter saves, Escape cancels. */
function CellEditor({ column, initial, isDefault, onDone, style }: { column: GridColumn; initial: string | null; isDefault: boolean; style: CSSProperties; onDone(value: string | null | undefined): void }) {
  const { tr } = useI18n();
  const [text, setText] = useState(initial ?? '');
  // Nothing typed yet: leaving stages nothing (a NULL or DEFAULT cell never becomes an empty string by itself).
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement & HTMLSelectElement>(null);
  useEffect(() => { input.current?.focus(); if (input.current && 'select' in input.current && column.kind !== 'bool') input.current.select(); }, [column.kind]);
  const commit = (asNull = false, value = text, typed = touched) => {
    const r = cellCommit({ touched: typed, asNull, text: value, kind: column.kind, typeName: column.typeName });
    if (r.kind === 'error') { setError(tr(r.error)); return; }
    onDone(r.kind === 'none' ? undefined : r.value);
  };
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { e.preventDefault(); onDone(undefined); }
  };
  return (
    <div data-testid="db-cell-editor" className="db-cell-editor" style={style} onMouseDown={(e) => e.stopPropagation()}>
      {column.kind === 'bool' ? (
        <select ref={input} className="db-cell-input" aria-label={column.name} value={text === '' && initial === null ? '' : text} onKeyDown={onKey}
          onChange={(e) => (e.target.value === '' ? commit(true) : commit(false, e.target.value, true))}>
          <option value="">NULL</option><option value="t">true</option><option value="f">false</option>
        </select>
      ) : (
        <input ref={input} className={`db-cell-input ${isNumericKind(column.kind) ? 'num' : ''} ${!touched && initial === null ? 'db-input-null' : ''}`} value={text} spellCheck={false}
          placeholder={!touched && initial === null ? (isDefault ? 'DEFAULT' : 'NULL') : ''} data-state={!touched && initial === null ? (isDefault ? 'default' : 'null') : undefined}
          onChange={(e) => { setText(e.target.value); setTouched(true); setError(null); }} onKeyDown={onKey} onBlur={() => commit()} aria-label={column.name} />
      )}
      <Button className="db-null-btn" size="sm" title={tr('Ustaw NULL')} onMouseDown={(e) => { e.preventDefault(); commit(true); }}>NULL</Button>
      {error && <div data-testid="db-cell-error" className="db-cell-error" role="alert">{error}</div>}
    </div>
  );
}

export const DbGrid = memo(function DbGrid(props: DbGridProps) {
  const { tr } = useI18n();
  const { columns, rowCount } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, left: 0, width: 800, height: 400 });
  const [focus, setFocus] = useState<CellPos | null>(null);
  const [anchor, setAnchor] = useState<CellPos | null>(null);
  const [editing, setEditing] = useState<CellPos | null>(null);
  const [liveWidths, setLiveWidths] = useState<Record<string, number> | null>(null);
  const dragging = useRef(false);
  const range = focus && anchor ? rangeOf(anchor, focus) : null;
  const widthsSource = liveWidths ?? props.widths ?? {};
  const widths = useMemo(() => columns.map((c) => widthsSource[c.name] ?? defaultColumnWidth(c.name, c.kind, c.typeName)), [columns, widthsSource]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, left: el.scrollLeft, width: el.clientWidth, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (el) { el.scrollTop = 0; setView((v) => ({ ...v, top: 0 })); }
    setFocus(null); setAnchor(null); setEditing(null);
  }, [props.resetKey]);

  const rw = rowWindow(view.top, view.height - HEAD, ROW, rowCount, 8);
  const cw = columnWindow(widths, Math.max(0, view.left - RN), view.width - RN, 2);
  // The first column of the key stays in place, unless it would take the room of the others.
  const pinned = columns[0]?.key && widths[0] <= view.width * 0.4 ? widths[0] : 0;
  const visibleCols: number[] = pinned ? [0] : [];
  for (let c = Math.max(cw.start, visibleCols.length); c < cw.end; c++) visibleCols.push(c);
  /** Where a column stands, from `origin` on: the head starts at the edge, a row after its space. */
  const place = (c: number, origin: number): CSSProperties => ({ left: pinned && c === 0 ? RN : RN - origin + cw.lefts[c], width: widths[c] });

  const rowsOf = (r: CellRange): DbValue[][] => {
    const out: DbValue[][] = [];
    for (let i = r.r0; i <= Math.min(rowCount - 1, r.r1); i++) {
      const row: DbValue[] = [];
      for (let c = r.c0; c <= Math.min(columns.length - 1, r.c1); c++) row.push(props.cell(i, c).value ?? null);
      out.push(row);
    }
    return out;
  };
  // The rows of the selection are a contiguous range: its bounds (no spread of a possibly huge list).
  const full = (rows: number[]): CellRange => ({ r0: rows[0] ?? 0, r1: rows[rows.length - 1] ?? 0, c0: 0, c1: columns.length - 1 });
  const copy = (r: CellRange, format: 'tsv' | 'csv' | 'json') => {
    const data = rowsOf(r);
    const cols = columns.slice(r.c0, r.c1 + 1);
    const text = format === 'tsv' ? rowsToTsv(data) : format === 'csv' ? rowsToCsv(cols, data) : rowsToJson(cols, data);
    window.mc.clipboardWrite(text);
  };
  const rowsIn = (r: CellRange): number[] => {
    const out: number[] = [];
    for (let i = r.r0; i <= r.r1 && i < rowCount; i++) out.push(i);
    return out;
  };
  const reveal = (p: CellPos) => {
    const el = scroller.current;
    if (!el) return;
    const top = HEAD + p.row * ROW;
    if (top < el.scrollTop + HEAD) el.scrollTop = top - HEAD;
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
    const left = RN + cw.lefts[p.col];
    const w = widths[p.col] ?? 0;
    if (pinned && p.col === 0) return;
    if (left < el.scrollLeft + RN + pinned) el.scrollLeft = left - RN - pinned;
    else if (left + w > el.scrollLeft + el.clientWidth) el.scrollLeft = left + w - el.clientWidth;
  };
  useEffect(() => {
    const r = props.reveal;
    if (!r || r.row >= rowCount) return;
    const p = { row: r.row, col: 0 };
    setFocus(p); setAnchor(p);
    reveal(p);
    scroller.current?.focus();
  }, [props.reveal?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  const startEdit = (p: CellPos, isByKey?: boolean) => {
    if (!props.canEdit?.(p.row, p.col) || !props.onEdit) {
      const v = props.cell(p.row, p.col).value;
      if (props.onOpenValue && v !== undefined && v !== null) props.onOpenValue(p.row, p.col, isByKey);
      return;
    }
    const col = columns[p.col];
    const v = props.cell(p.row, p.col).value;
    // JSON, long and truncated values open in the side viewer (it edits them there).
    if (v !== undefined && v !== null && (isTruncated(v) || v.length > 200 || v.includes('\n') || col.kind === 'json') && props.onOpenValue) { props.onOpenValue(p.row, p.col, isByKey); return; }
    setEditing(p);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing || !rowCount || !columns.length) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'c') { if (range) { e.preventDefault(); copy(range, 'tsv'); } return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setAnchor({ row: 0, col: 0 }); setFocus({ row: rowCount - 1, col: columns.length - 1 }); return; }
    if (focus && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
      e.preventDefault();
      const box = scroller.current?.querySelector('.db-gcell.focus')?.getBoundingClientRect();
      if (box && range) cellMenu(box.left, box.bottom, range);
      return;
    }
    const cur = focus ?? { row: 0, col: 0 };
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); if (focus) startEdit(focus, true); return; }
    if (e.key === 'Delete' && props.onDeleteKey && range) { e.preventDefault(); props.onDeleteKey(rowsIn(range)); return; }
    const next = moveCell(cur, e.key === 'Tab' && e.shiftKey ? 'ArrowLeft' : e.key, rowCount, columns.length, Math.max(1, Math.floor((view.height - HEAD) / ROW) - 1));
    if (next === cur && !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Tab'].includes(e.key)) return;
    e.preventDefault();
    setFocus(next);
    if (!e.shiftKey || e.key === 'Tab') setAnchor(next);
    reveal(next);
  };
  /** The menu under the pointer is about what was pressed: a part of the selection, or else that place, which becomes the selection. */
  const pressedMenu = (e: MouseEvent, isSelected: boolean, from: CellPos, to: CellPos) => {
    e.preventDefault();
    if (!isSelected) { setAnchor(from); setFocus(to); }
    cellMenu(e.clientX, e.clientY, isSelected && range ? range : rangeOf(from, to));
  };
  const cellMenu = (x: number, y: number, range: CellRange) => {
    const rows = rowsIn(range);
    const single = range.r0 === range.r1 && range.c0 === range.c1;
    const extra = props.menuItems?.(rows, range) ?? [];
    openMenu(x, y, [
      { id: 'copy', label: single ? tr('Kopiuj wartość') : tr('Kopiuj zaznaczenie'), shortcut: 'Ctrl+C', onSelect: () => copy(range, 'tsv') },
      { id: 'copy-csv', label: tr('Kopiuj zaznaczenie jako CSV'), onSelect: () => copy(range, 'csv') },
      { id: 'copy-json', label: tr('Kopiuj zaznaczenie jako JSON'), onSelect: () => copy(range, 'json') },
      { id: 'copy-rows', label: rows.length > 1 ? tr('Kopiuj wiersze') : tr('Kopiuj wiersz'), onSelect: () => copy(full(rows), 'tsv') },
      { id: 'copy-rows-json', label: tr('Kopiuj wiersze jako JSON'), onSelect: () => copy(full(rows), 'json') },
      ...(single && props.onOpenValue ? [{ id: 'show-value', label: tr('Pokaż wartość'), onSelect: () => props.onOpenValue!(range.r0, range.c0) }] : []),
      ...(single && props.canEdit?.(range.r0, range.c0) ? [
        { id: 'edit', label: tr('Edytuj'), shortcut: 'Enter', onSelect: () => startEdit({ row: range.r0, col: range.c0 }) },
        { id: 'set-null', label: tr('Ustaw NULL'), onSelect: () => props.onEdit!(range.r0, range.c0, null) },
      ] : []),
      ...(extra.length ? [{ separator: true } as MenuItem, ...extra] : []),
    ]);
  };

  // Column resizing: drag the right edge of a header.
  const resize = (col: number, startX: number) => {
    const base = widths[col];
    const name = columns[col].name;
    let last = { ...widthsSource };
    const move = (e: globalThis.MouseEvent) => { last = { ...widthsSource, [name]: clampColumnWidth(base + e.clientX - startX) }; setLiveWidths(last); };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); setLiveWidths(null); props.onWidths?.(last); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  useEffect(() => { const up = () => { dragging.current = false; }; window.addEventListener('mouseup', up); return () => window.removeEventListener('mouseup', up); }, []);

  const total = RN + cw.total + EDGE;
  const sortOf = (name: string) => props.sort?.findIndex((s) => s.column === name) ?? -1;
  const first = props.firstNumber ?? 1;
  const rowsShown: ReactNode[] = [];
  for (let r = rw.start; r < rw.end; r++) {
    const state = props.rowState?.(r) ?? null;
    // One cell or a whole row: the row is chosen. A part of several columns: only its cells.
    const isRange = !!range && r >= range.r0 && r <= range.r1;
    const isWhole = isRange && ((range.c0 === 0 && range.c1 === columns.length - 1) || (range.c0 === range.c1 && range.r0 === range.r1));
    rowsShown.push(
      <div key={r} data-testid={`db-row-${r}`} data-state={state ?? undefined} className={`db-grow ${state ?? ''} ${isWhole ? 'is-selected' : ''}`} style={{ top: r * ROW }} role="row" aria-rowindex={r + 2}>
        <span data-testid="db-rn" className="db-rn" role="rowheader" aria-label={String(first + r)}
          onMouseDown={(e) => { if (e.button !== 0) return; e.preventDefault(); scroller.current?.focus(); const end = { row: r, col: columns.length - 1 }; if (e.shiftKey && anchor) setFocus(end); else { setAnchor({ row: r, col: 0 }); setFocus(end); } }}
          onContextMenu={(e) => pressedMenu(e, isRange, { row: r, col: 0 }, { row: r, col: columns.length - 1 })}>
          {state === 'changed' ? <i className="db-mark" /> : state && <Icon name={STATE_ICON[state]} size={12} />}
        </span>
        {visibleCols.map((c) => {
          const col = columns[c];
          const { value, changed } = props.cell(r, c);
          const sel = inRange(range, r, c);
          const isFocus = focus?.row === r && focus.col === c;
          return (
            <span key={c} role="gridcell" data-col={c} aria-selected={sel}
              data-testid="db-gcell" data-state={changed ? 'changed' : undefined}
              className={`db-gcell ${isNumericKind(col.kind) ? 'num' : ''} ${col.key ? 'key' : ''} ${col.kind === 'json' ? 'json' : ''} ${pinned && c === 0 ? 'is-pinned' : ''} ${sel && !isWhole ? 'sel' : ''} ${isFocus ? 'focus' : ''} ${changed ? 'changed' : ''}`}
              style={place(c, EDGE)}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                scroller.current?.focus();
                const p = { row: r, col: c };
                setFocus(p);
                if (!e.shiftKey || !anchor) setAnchor(p);
                dragging.current = true;
              }}
              onMouseEnter={(e) => { if (dragging.current && e.buttons === 1) setFocus({ row: r, col: c }); }}
              onDoubleClick={() => startEdit({ row: r, col: c })}
              onContextMenu={(e) => pressedMenu(e, sel, { row: r, col: c }, { row: r, col: c })}>
              {value === undefined ? <span className="db-default">DEFAULT</span> : value === null ? <span data-testid="db-null" className="db-null">NULL</span> : cellText(value, col.kind)}
            </span>
          );
        })}
      </div>,
    );
  }
  const edit = editing && editing.row < rowCount ? editing : null;
  const editInitial = edit ? props.cell(edit.row, edit.col).value : undefined;

  return (
    <div className="db-grid-box">
      <div data-testid="db-grid" className={`db-grid ${view.left > 0 ? 'is-aside' : ''}`} aria-busy={props.isReading || undefined} ref={scroller} tabIndex={0} role="grid" aria-label={props.label} aria-rowcount={rowCount + 1} aria-colcount={columns.length}
        onKeyDown={onKey} onScroll={(e) => { const el = e.currentTarget; setView({ top: el.scrollTop, left: el.scrollLeft, width: el.clientWidth, height: el.clientHeight }); }}>
        <div data-testid="db-ghead" className="db-ghead" style={{ width: total }} role="row">
          <span className="db-rn db-corner" onMouseDown={(e) => { e.preventDefault(); if (rowCount && columns.length) { setAnchor({ row: 0, col: 0 }); setFocus({ row: rowCount - 1, col: columns.length - 1 }); } }} />
          {visibleCols.map((c) => {
            const col = columns[c];
            const s = sortOf(col.name);
            const sort = s >= 0 ? props.sort![s] : null;
            return (
              <span key={c} data-testid={`db-hcell-${col.name}`} className={`db-hcell ${isNumericKind(col.kind) ? 'num' : ''} ${pinned && c === 0 ? 'is-pinned' : ''}`} style={place(c, 0)} role="columnheader" data-col={col.name}
                aria-sort={sort ? (sort.desc ? 'descending' : 'ascending') : undefined}
                title={`${col.name} · ${col.typeName}${props.onSort ? `\n${tr('Kliknij, aby sortować (Shift: kolejna kolumna)')}` : ''}`}
                onClick={(e) => props.onSort?.(col.name, e.shiftKey)}>
                <span className="db-hname">{col.name}</span><span className="db-htype">{col.typeName}</span>
                {sort && <span className={`db-sortdir ${sort.desc ? '' : 'is-up'}`}><Icon name="chevron-down" size={12} />{props.sort!.length > 1 ? s + 1 : ''}</span>}
                <span className="db-resize" onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); resize(c, e.clientX); }} onClick={(e) => e.stopPropagation()} />
              </span>
            );
          })}
        </div>
        <div className="db-gbody" style={{ height: rowCount * ROW, width: total }}>
          {rowsShown}
          {edit && (
            <CellEditor key={`${edit.row}:${edit.col}`} column={columns[edit.col]} isDefault={editInitial === undefined} initial={editInitial === undefined ? null : editInitial === null ? null : isTruncated(editInitial) ? editInitial.head : editInitial}
              style={{ top: edit.row * ROW, left: RN + (pinned && edit.col === 0 ? view.left : cw.lefts[edit.col]), minWidth: widths[edit.col] }}
              onDone={(value) => { const p = edit; setEditing(null); scroller.current?.focus(); if (value !== undefined) props.onEdit?.(p.row, p.col, value); }} />
          )}
        </div>
      </div>
      {props.isReading && <span className="db-reading" aria-hidden="true" />}
      {!rowCount && (props.isReading ? (
        <div className="db-bars" aria-hidden="true">
          {Array.from({ length: READING_ROWS }, (_, r) => <div key={r} className="db-bars-row">{(widths.length ? widths : UNKNOWN).slice(0, 12).map((width, c) => <span key={c} style={{ width }}><i style={{ width: `${35 + ((r * 37 + c * 53) % 45)}%` }} /></span>)}</div>)}
        </div>
      ) : <div className="db-grid-empty">{props.empty === undefined ? tr('Brak wierszy') : props.empty}</div>)}
    </div>
  );
});
