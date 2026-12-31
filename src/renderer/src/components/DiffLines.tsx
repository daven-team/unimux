// The lines of a unified diff (the Git diff and the save-conflict diff) with the find widget: Ctrl+F searches every line, the
// removed and the added side alike, marks the matches and scrolls to the current one. A head above them can go from change to change.
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { GIT_DIFF_LINES, parseUnifiedDiff, type DiffLine } from '../../../shared/git';
import type { ItemMatch } from '../../../shared/findItems';
import { changeStarts } from '../../../shared/gitUi';
import { visibleText } from '../dashboard/scriptText';
import { ItemText, useFileFinder, useItemFind } from './itemFind';
import type { FileFinder } from './MarkdownPreview';
import './findWidget.css';
import './gitPanel.css';

/**
 * The lines of a unified diff, the first `first` of them until `showMore`: thousands at once would block the window. With
 * `whole` (a change that waits for the user) every line can be reached, a part at a time.
 */
export function useUnifiedDiff(text: string, first: number, whole = false, step = GIT_DIFF_LINES) {
  const [limit, setLimit] = useState(first);
  const { lines, cut } = useMemo(() => parseUnifiedDiff(text, whole ? Infinity : GIT_DIFF_LINES), [text, whole]);
  const width = useMemo(() => String(lines.reduce((max, l) => Math.max(max, l.oldNo ?? 0, l.newNo ?? 0), 1)).length, [lines]);
  const shown = useMemo(() => lines.slice(0, limit), [lines, limit]);
  return { shown, width, total: lines.length, more: shown.length < lines.length, cut, showMore: () => setLimit(limit + step) };
}

/** The lines of a block, which a file tab lays out only near the view (gitPanel.css). A diff no longer than one has none. */
const BLOCK = 100;

/**
 * The number of the first line that `is` true of, or null. A block that was never laid out only keeps a place, and its rows,
 * once asked, answer from past its end: the blocks say where to look, and only the rows of those from the view on are measured.
 */
function firstLine(box: HTMLElement, is: (rect: DOMRect) => boolean): number | null {
  const top = box.getBoundingClientRect().top;
  const blocks = box.querySelectorAll('.git-diff-block');
  for (const block of blocks.length ? blocks : [box]) {
    if (block.getBoundingClientRect().bottom < top) continue;
    for (const row of block.querySelectorAll<HTMLElement>('[data-line]')) if (is(row.getBoundingClientRect())) return Number(row.dataset.line);
  }
  return null;
}

/** The row and where it is, or no place when its block is out of the view. */
function rowOf(box: HTMLElement, line: number): { row: HTMLElement; rect: DOMRect | null } | null {
  const row = box.querySelector<HTMLElement>(`[data-line="${line}"]`);
  if (!row) return null;
  const view = box.getBoundingClientRect();
  const block = (row.closest('.git-diff-block') ?? row).getBoundingClientRect();
  return { row, rect: block.bottom < view.top || block.top > view.bottom ? null : row.getBoundingClientRect() };
}

/** Goes to the next (1) or the previous (-1) change and says which one it is, counted from 1. */
export type ChangeStepper = RefObject<((way: 1 | -1) => number) | null>;

export function DiffLines({ lines, width, label, finder, stepper, children }: { lines: readonly DiffLine[]; width: number; label: string; finder?: FileFinder; stepper?: ChangeStepper; children?: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const texts = useMemo(() => lines.map((line) => visibleText(line.text)), [lines]);
  const find = useItemFind(texts, {
    scroller,
    reveal: (match: ItemMatch) => {
      const box = scroller.current;
      const found = box && rowOf(box, match.item);
      if (!found) return;
      const { row, rect } = found;
      const view = box.getBoundingClientRect();
      // Below the widget and above the bottom edge: leave the view where it is.
      if (rect && rect.top >= view.top + 44 && rect.bottom <= view.bottom - 8) return;
      row.scrollIntoView({ block: 'center' });
    },
    firstVisible: () => {
      const box = scroller.current;
      if (!box) return 0;
      const top = box.getBoundingClientRect().top;
      return firstLine(box, (rect) => rect.bottom > top) ?? 0;
    },
  });
  useFileFinder(finder, find.open);
  useEffect(() => {
    if (!stepper) return;
    const starts = changeStarts(lines);
    let at = -1;
    stepper.current = (way) => {
      const box = scroller.current;
      if (!box || !starts.length) return 0;
      const view = box.getBoundingClientRect();
      const last = at >= 0 ? rowOf(box, starts[at])?.rect : null;
      // From the change last gone to while it is still on screen, else from what is.
      if (last && last.top >= view.top && last.top <= view.bottom) at += way;
      else {
        const line = firstLine(box, (rect) => rect.top >= view.top) ?? lines.length;
        const next = starts.findIndex((start) => start >= line);
        at = (next < 0 ? starts.length : next) - (way === 1 ? 0 : 1);
      }
      at = Math.min(starts.length - 1, Math.max(0, at));
      box.querySelector(`[data-line="${starts[at]}"]`)!.scrollIntoView({ block: 'center' });
      return at + 1;
    };
    return () => { stepper.current = null; };
  }, [lines, stepper]);
  const row = (line: DiffLine, i: number): ReactNode => (
    <div key={i} data-testid="git-diff-line" data-kind={line.kind} className={`git-diff-line ${line.kind}`} role="row" data-line={i}>
      <span className="ln" aria-hidden>{line.oldNo ?? ''}</span>
      <span className="ln" aria-hidden>{line.newNo ?? ''}</span>
      <span data-testid="git-diff-sign" className="sign" aria-hidden>{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ''}</span>
      <span className="code">{texts[i] ? <ItemText text={texts[i]} item={i} find={find} /> : ' '}</span>
    </div>
  );
  const block = (_: unknown, n: number): ReactNode => {
    const own = lines.slice(n * BLOCK, (n + 1) * BLOCK);
    return <div key={n} className="git-diff-block" role="rowgroup" style={{ ['--lines' as string]: own.length }}>{own.map((line, i) => row(line, n * BLOCK + i))}</div>;
  };
  return (
    <div className="find-host" onKeyDown={find.onKeyDown}>
      <div ref={scroller} data-testid="git-diff" className="git-diff" role="table" tabIndex={0} aria-label={label} style={{ ['--ln' as string]: `${width}ch` }}>
        {lines.length > BLOCK ? Array.from({ length: Math.ceil(lines.length / BLOCK) }, block) : lines.map(row)}
        {children}
      </div>
      {find.widget}
    </div>
  );
}
