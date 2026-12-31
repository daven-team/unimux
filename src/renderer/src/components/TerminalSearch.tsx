// Search in the text of every terminal of this window, also of grids that are not in front: a line that an agent or a command
// printed somewhere, and Enter goes to its cell with the find open on it.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cellOwners, ownsCell } from '../../../shared/detached';
import { hitExcerpt, searchLines, terminalLines, type TerminalHit, type TerminalLine } from '../../../shared/terminalSearch';
import { focusCell } from '../actions';
import { useI18n } from '../i18n';
import { leaveSettings } from '../settings/openSettings';
import { closeModal, getS, getUi } from '../store';
import { readRows } from '../terminals/bufferRows';
import { openTerminalFind } from '../terminals/terminalFind';
import { terminals } from '../terminals/TerminalManager';
import { Dialog, EmptyState, Item, PanelList, SearchField, SectionLabel } from '../ui';
import { detachedId } from '../windowRole';
import { waitingRowInfo } from './waitingRow';
import './terminalSearch.css';

interface Place { cellId: string; projectId: string; tabId: string }
interface Found extends Place { hits: TerminalHit[]; count: number }

const PER_CELL = 5;
const DEBOUNCE_MS = 120;
/** One letter is in every line of every terminal. */
const FEWEST_LETTERS = 2;

const linesOf = (cellId: string): TerminalLine[] | null => {
  const term = terminals.xterm(cellId);
  return term ? terminalLines(readRows(term)) : null;
};

function openPlaces(): Place[] {
  const s = getS();
  const owners = cellOwners(s);
  return s.projects.flatMap((p) => p.tabs.flatMap((t) => t.cells.filter((c) => ownsCell(owners, detachedId, c.id) && terminals.xterm(c.id)).map((c) => ({ cellId: c.id, projectId: p.id, tabId: t.id }))));
}

export function TerminalSearch() {
  const { tr } = useI18n();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ query: string; cells: Found[] } | null>(null);
  const [sel, setSel] = useState(0);
  const [places] = useState(openPlaces);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  /** The text as it was when the window opened: a letter more does not read all of it again. */
  const lines = useRef(new Map<string, TerminalLine[]>());

  useEffect(() => {
    if (query.trim().length < FEWEST_LETTERS) { setFound(null); return; }
    let timer: ReturnType<typeof setTimeout>;
    const cells: Found[] = [];
    // One terminal at a time: twenty long ones together would hold the window up.
    const next = (index: number) => {
      const place = places[index];
      if (!place) { setFound({ query, cells }); return; }
      let text = lines.current.get(place.cellId);
      if (!text) lines.current.set(place.cellId, text = linesOf(place.cellId) ?? []);
      const result = searchLines(text, query, PER_CELL);
      if (result.count) cells.push({ ...place, ...result });
      timer = setTimeout(() => next(index + 1), 0);
    };
    timer = setTimeout(() => next(0), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, places]);

  const flat = useMemo(() => found?.cells.flatMap((cell) => cell.hits.map((hit) => ({ cell, hit }))) ?? [], [found]);
  useEffect(() => { setSel(0); }, [found]);
  useEffect(() => { listRef.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' }); }, [sel, found]);

  const go = (at: number) => {
    const picked = flat[at];
    if (!picked || !found) return;
    const { cell: { cellId }, hit } = picked;
    closeModal();
    leaveSettings();
    focusCell(cellId);
    // The output went on since the window opened: the same line, wherever it is now.
    const now = searchLines(linesOf(cellId) ?? [], found.query, Infinity).hits.filter((line) => line.text === hit.text);
    const near = now.sort((a, b) => Math.abs(a.row - hit.row) - Math.abs(b.row - hit.row))[0];
    const term = terminals.xterm(cellId);
    // The find starts at the last match above the bottom of the view.
    if (near && term) term.scrollToLine(Math.max(0, near.row - Math.floor(term.rows / 2)));
    // focusCell gives the keyboard to the terminal two frames from now; the find takes it after that.
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => openTerminalFind(cellId, found.query))));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step) { e.preventDefault(); setSel(Math.max(0, Math.min(flat.length - 1, sel + step))); }
    else if (e.key === 'Enter') { e.preventDefault(); go(sel); }
  };

  const s = getS();
  const owners = cellOwners(s);
  let index = -1;
  return (
    <Dialog open onClose={closeModal} title={tr('Szukaj we wszystkich terminalach')} testId="dialog-terminal-search" size="lg">
      <div className="terminal-search">
        <SearchField testId="terminal-search-query" className="terminal-search__field" autoFocus value={query} onChange={setQuery} onKeyDown={onKeyDown} placeholder={tr('Szukaj tekstu…')}
          role="combobox" aria-label={tr('Szukaj we wszystkich terminalach')} aria-expanded={flat.length > 0} aria-controls={flat.length ? listId : undefined}
          aria-activedescendant={flat.length ? `${listId}-${sel}` : undefined} />
        <div className="terminal-search__status" role="status">
          {found && flat.length > 0 ? tr('Wiersze: {lines} · Komórki: {cells}', { lines: found.cells.reduce((sum, cell) => sum + cell.count, 0), cells: found.cells.length }) : tr('Przeszukiwane terminale: {count}', { count: places.length })}
        </div>
        {found && !flat.length && <EmptyState icon="search" title={tr('Tego tekstu nie ma w żadnym terminalu.')} />}
        {found && flat.length > 0 && (
          <PanelList ref={listRef} id={listId} role="listbox" ariaLabel={tr('Wyniki')} className="terminal-search__list">
            {found.cells.map((cell) => {
              const info = waitingRowInfo(s, cell, getUi().sessionTitles, tr, owners);
              return (
                <div key={cell.cellId} className="terminal-search__cell">
                  <SectionLabel count={cell.count}>{info ? `${info.label} · ${info.tab} · ${info.project}` : ''}</SectionLabel>
                  {cell.hits.map((hit) => {
                    const at = ++index;
                    const { before, match, after } = hitExcerpt(hit);
                    return <Item key={hit.row} id={`${listId}-${at}`} testId="terminal-search-hit" selected={at === sel} onClick={() => go(at)} title={<span className="terminal-search__line">{before}<mark>{match}</mark>{after}</span>} />;
                  })}
                </div>
              );
            })}
          </PanelList>
        )}
      </div>
    </Dialog>
  );
}
