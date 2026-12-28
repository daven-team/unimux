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
export function useUnifiedDiff(text: string, first: number, whole = false) {
  const [limit, setLimit] = useState(first);
  const { lines, cut } = useMemo(() => parseUnifiedDiff(text, whole ? Infinity : GIT_DIFF_LINES), [text, whole]);
  const width = useMemo(() => String(lines.reduce((max, l) => Math.max(max, l.oldNo ?? 0, l.newNo ?? 0), 1)).length, [lines]);
  const shown = useMemo(() => lines.slice(0, limit), [lines, limit]);
  return { shown, width, total: lines.length, more: shown.length < lines.length, cut, showMore: () => setLimit(limit + GIT_DIFF_LINES) };
}

/** The lines of a block, which a file tab lays out only near the view (gitPanel.css). A diff no longer than one has none. */
const BLOCK = 100;

/** Goes to the next (1) or the previous (-1) change and says which one it is, counted from 1. */
export type ChangeStepper = RefObject<((way: 1 | -1) => number) | null>;

export function DiffLines({ lines, width, label, finder, stepper, children }: { lines: readonly DiffLine[]; width: number; label: string; finder?: FileFinder; stepper?: ChangeStepper; children?: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const texts = useMemo(() => lines.map((line) => visibleText(line.text)), [lines]);
  const find = useItemFind(texts, {
    scroller,
    reveal: (match: ItemMatch) => {
      const box = scroller.current;
      const row = box?.querySelector<HTMLElement>(`[data-line="${match.item}"]`);
      if (!box || !row) return;
      const rect = row.getBoundingClientRect();
      const view = box.getBoundingClientRect();
      // Below the widget and above the bottom edge: leave the view where it is.
      if (rect.top >= view.top + 44 && rect.bottom <= view.bottom - 8) return;
      row.scrollIntoView({ block: 'center' });
    },
    firstVisible: () => {
      const box = scroller.current;
      if (!box) return 0;
      const top = box.getBoundingClientRect().top;
      const rows = box.querySelectorAll<HTMLElement>('[data-line]');
      for (const row of rows) if (row.getBoundingClientRect().bottom > top) return Number(row.dataset.line);
      return 0;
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
      const top = (i: number): number => box.querySelector(`[data-line="${starts[i]}"]`)!.getBoundingClientRect().top;
      // From the change last gone to while it is still on screen, else from what is.
      if (at >= 0 && top(at) >= view.top && top(at) <= view.bottom) at += way;
      else { const next = starts.findIndex((_, i) => top(i) >= view.top); at = way === 1 ? (next < 0 ? starts.length : next) : (next < 0 ? starts.length : next) - 1; }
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
