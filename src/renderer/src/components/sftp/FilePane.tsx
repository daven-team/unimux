// One side of the SFTP tab: a head (whose files, back, up, the path, "..."), three columns that sort and a windowed list
// (folders with thousands of entries render only the rows on screen). Multi-select with Ctrl/Shift click and the keyboard
// (arrows, Home/End, Page keys, Enter opens, Backspace goes up, Delete, F2, Ctrl+A); typing filters the folder.
// Entries drag to the other side; drops come from there (SFTP_DRAG_MIME) or from the OS (Files). A drag onto a folder row, a
// path segment or ".." of the same side moves the entries there; Ctrl+X / Ctrl+V cut and paste, F5 lists the folder again (the
// old rows stay, dimmed, until the new listing came).
// The menus list only what can run (shared/sftpMenu.ts).
// A drag that starts outside the entries' names (the empty list, the other columns of a row) draws a marquee: the rows it
// touches are selected live (Ctrl/Cmd adds to the selection) and the list scrolls near its edges. An entry drags from its icon
// or name.
// The path takes a typed one (PathBar.tsx): a click on it, Ctrl+L, F4 or Alt+D.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { rowSlots, rowWindow } from '../../../../shared/virtualRows';
import {
  clickSelect, EMPTY_SELECTION, extraColumnsOf, filterEntries, fitColumns, formatBytes, isFolderLike, itemsText, kindLabel, liveSelection, marqueeRows, marqueeSelect, moveSelect, parseColumns, resolveDrop, resolveMove, selectAll, selectedText,
  SFTP_DRAG_MIME, sortEntries, toggleColumn, toggleSort, DEFAULT_SORT, type Crumb, type PaneEntry, type ActiveDrag, type ExtraColumn, type Selection, type SftpDragPayload, type SortKey, type SortOrder,
} from '../../../../shared/sftpView';
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import type { PaneMenuInput } from '../../../../shared/sftpMenu';
import { isFileLike } from '../../../../shared/editorSource';
import { useI18n } from '../../i18n';
import { openMenu } from '../../ui/ContextMenu';
import { FootBar } from '../../ui/FootBar';
import { MoreButton } from '../../ui/MoreButton';
import type { MenuItem } from '../../ui/types';
import { FileIcon, FolderIcon } from '../FileIcon';
import { cx } from '../../ui/cx';
import { Button, Icon, IconButton, SearchField } from '../../ui';
import { PathBar, type PathInput } from './PathBar';

export const ROW_HEIGHT = 26;
/** A press moves this far (px) before it becomes a marquee; less is a click. */
const MARQUEE_SLOP = 4;
/** Near the list's top or bottom edge (px) a marquee scrolls the list. */
const MARQUEE_EDGE = 28;
/** Where a press starts an entry drag instead of a marquee. */
const DRAG_HANDLE = '.sftp-icon, .sftp-name, .sftp-link';

interface MarqueeBox { left: number; top: number; width: number; height: number }

export interface PaneFolder {
  /** null until the first listing arrived. */
  path: string | null;
  entries: PaneEntry[];
  loading: boolean;
  error: string | null;
  truncated: boolean;
  canBack: boolean;
  canForward: boolean;
  canUp: boolean;
  /** The folder above (the ".." row); null at the top. On Windows a drive root goes up to the drive list (DRIVES). */
  parentPath: string | null;
}

export interface PaneProps {
  side: 'local' | 'remote';
  label: string;
  /** The start of the head: whose files these are, or the switch between both sides where only one has room. */
  name: ReactNode;
  /** The end of the head while a placeholder shows (the button that leaves the list of hosts). */
  headEnd?: ReactNode;
  /** The other side has the room now: this one stays as it is, unseen. */
  isAway?: boolean;
  folder: PaneFolder;
  crumbs: Crumb[];
  /** How the path bar reads a typed path (1.0.8). */
  pathInput: PathInput;
  onOpen(path: string): void;
  /** A file was opened (double click, Enter): it opens in an editor tab (0.9.9). */
  onOpenFile?(entry: PaneEntry): void;
  onBack(): void;
  onForward(): void;
  onUp(): void;
  /** The menu of a right click on entries or on the empty list, or of the "..." with what the pane itself adds (empty: no menu). */
  menu(place: PaneMenuInput['place'], selected: PaneEntry[], own?: PaneOwnActions): MenuItem[];
  /** Sending to the other side by a button, where only one side shows; undefined without a folder there. */
  send?: { label: string; /** The same with the folder it goes into. */ hint: string; icon: 'upload' | 'download'; run(selected: PaneEntry[]): void };
  onDelete(selected: PaneEntry[]): void;
  onRename(entry: PaneEntry): void;
  /** Entries dragged from the other pane were dropped into `targetDir`. */
  onDropEntries(payload: SftpDragPayload, targetDir: string): void;
  /** Files from the OS (Explorer, Finder, the desktop) were dropped into `targetDir`. */
  onDropFiles(paths: string[], targetDir: string): void;
  /** Entries of this pane dragged onto one of its folders (a row, a path segment or ".."): a move. */
  onMoveEntries(paths: string[], targetDir: string): void;
  /** F5, the refresh button. */
  onRefresh(): void;
  /** Ctrl+X: these entries are cut (shown dimmed until pasted). */
  onCut(selected: PaneEntry[]): void;
  /** Ctrl+V: the cut entries go into the shown folder. */
  onPaste(): void;
  /** Paths cut from this pane (dimmed rows). */
  cutPaths?: ReadonlySet<string>;
  /** No drop target (the drive list, a remote pane without a session). */
  dropDisabled?: boolean;
  /** The end of the foot (the transfers under way). */
  footEnd?: ReactNode;
  /** Shown instead of the path and the list (the list of hosts, a login prompt, a connection under way or ended). */
  placeholder?: ReactNode;
}

/** What the "..." of a pane does in the pane itself. */
export interface PaneOwnActions { filter(): void; columns: MenuItem[] }

/** The drag started in a pane of this window (dragover cannot read the data, only its types). */
let activeDrag: ActiveDrag | null = null;
/** The entries being dragged, for the switch between the sides (its other word takes a drop too). */
export const sftpDrag = (): ActiveDrag | null => activeDrag;
export const endSftpDrag = (): void => { activeDrag = null; };

const COLUMN_LABEL: Record<SortKey, MessageKey> = { name: 'Nazwa', mtime: 'Zmieniono', size: 'Rozmiar', kind: 'Rodzaj', permissions: 'Uprawnienia', owner: 'Właściciel' };
/** The extra columns are a view preference of this computer. */
const columnsKey = (side: 'local' | 'remote') => `mc-sftp-columns-${side}-v1`;
/** The arrow at the end of a row, where only one side shows. */
const SEND_TRACK = '28px';
/** The buttons "back" and "forward" of a mouse. */
const MOUSE_BACK = 3, MOUSE_FORWARD = 4;

export function FilePane(p: PaneProps) {
  const { tr, language } = useI18n();
  const [sort, setSort] = useState<SortOrder>(DEFAULT_SORT);
  const [filter, setFilter] = useState('');
  const [isFiltering, setFiltering] = useState(false);
  /** Counts the times the filter was asked for: the field takes the focus, also when it is there already. */
  const [filterSeq, setFilterSeq] = useState(0);
  const filterInput = useRef<HTMLInputElement>(null);
  const [extra, setExtra] = useState<ExtraColumn[]>(() => parseColumns(localStorage.getItem(columnsKey(p.side)), p.side));
  const [sel, setSel] = useState<Selection>(EMPTY_SELECTION);
  const [over, setOver] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const [editingPath, setEditingPath] = useState(false);
  /** A typed path to a file opened its folder: this entry (by name) gets selected once it is listed. */
  const [pendingSelect, setPendingSelect] = useState<string | null>(null);
  const [view, setView] = useState({ top: 0, height: 400, width: 0 });
  // A compact 24-hour date in the column (an AM or PM would be the part that is cut off), the long one in its tooltip.
  const dates = useMemo(() => new Intl.DateTimeFormat(language, { year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), [language]);
  const longDates = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'medium' }), [language]);

  // A new folder starts unfiltered, unselected and at the top.
  useEffect(() => { setFilter(''); setFiltering(false); setSel(EMPTY_SELECTION); if (list.current) list.current.scrollTop = 0; }, [p.folder.path]);

  const rows = useMemo(() => sortEntries(filterEntries(p.folder.entries, filter), sort), [p.folder.entries, filter, sort]);
  const order = useMemo(() => rows.filter((r) => !r.unsafeName).map((r) => r.path), [rows]);
  const byPath = useMemo(() => new Map(rows.map((r) => [r.path, r])), [rows]);
  useEffect(() => setSel((s) => liveSelection(s, order)), [order]);
  const selected = sel.paths.map((x) => byPath.get(x)).filter((e): e is PaneEntry => !!e);
  const focusIndex = sel.focus ? rows.findIndex((r) => r.path === sel.focus) : -1;

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => el.clientWidth && setView((v) => (v.height === el.clientHeight && v.width === el.clientWidth && v.top === el.scrollTop ? v : { top: el.scrollTop, height: el.clientHeight, width: el.clientWidth }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // The list comes back with a new element after a placeholder.
  }, [!!p.placeholder]);
  // The ".." row sits above the windowed rows (one row height).
  const upRow = p.folder.parentPath !== null && p.folder.path !== null;
  const offset = upRow ? ROW_HEIGHT : 0;
  const slots = rowSlots(rowWindow(Math.max(0, view.top - offset), view.height, ROW_HEIGHT, rows.length), rows.length, focusIndex >= 0 ? [focusIndex] : []);

  const reveal = (index: number) => {
    const el = list.current;
    if (!el || index < 0) return;
    const top = index * ROW_HEIGHT + offset;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
  };
  // The file a typed path named: selected and scrolled into view (the exact name first, else one that differs in case).
  useEffect(() => {
    if (pendingSelect === null || p.folder.loading) return;
    const hit = rows.find((r) => r.name === pendingSelect && !r.unsafeName)
      ?? rows.find((r) => r.name.toLocaleLowerCase() === pendingSelect.toLocaleLowerCase() && !r.unsafeName);
    setPendingSelect(null);
    if (!hit) return;
    setSel(clickSelect(EMPTY_SELECTION, order, hit.path));
    reveal(rows.indexOf(hit));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSelect, rows, p.folder.loading]);

  const move = (m: number | 'home' | 'end', extend: boolean) => {
    const next = moveSelect(sel, order, m, extend);
    setSel(next);
    reveal(rows.findIndex((r) => r.path === next.focus));
  };
  /** Where the filter was opened by a key, the letter that opened it is its first one. */
  const startFilter = (text = '') => { if (p.folder.path === null) return; setFiltering(true); setFilterSeq((seq) => seq + 1); if (text) setFilter((now) => now + text); };
  const endFilter = () => { setFilter(''); setFiltering(false); list.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    const input = filterInput.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [filterSeq]);
  const onFilterKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); endFilter(); }
    if (e.key !== 'Enter' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    if (!order.length) return;
    list.current?.focus({ preventScroll: true });
    if (!sel.focus) setSel(clickSelect(EMPTY_SELECTION, order, order[0]));
  };
  const open = (e: PaneEntry) => {
    if (e.unsafeName) return;
    if (isFolderLike(e)) p.onOpen(e.path);
    else if (isFileLike(e)) p.onOpenFile?.(e);
  };

  /** The menu by a key: of the selection at its row, or of the folder. */
  const menuAtFocus = () => {
    const items = p.menu(selected.length ? 'entries' : 'empty', selected);
    const box = (list.current?.querySelector('.sftp-row.focus') ?? list.current)?.getBoundingClientRect();
    if (items.length && box) openMenu(box.left + 24, Math.min(box.bottom, box.top + ROW_HEIGHT), items);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const page = Math.max(1, Math.floor(view.height / ROW_HEIGHT) - 1);
    // A letter or digit starts the filter with itself (also one typed with AltGr, which counts as Ctrl+Alt).
    const isText = e.key.length === 1 && e.key !== ' ' && (e.getModifierState('AltGraph') || (!mod && !e.altKey));
    const handled = (() => {
      if (isText) { startFilter(e.key); return true; }
      switch (e.key) {
        case 'ArrowLeft': if (e.altKey && !mod) { if (p.folder.canBack) p.onBack(); return true; } return false;
        case 'ArrowRight': if (e.altKey && !mod) { if (p.folder.canForward) p.onForward(); return true; } return false;
        case 'ArrowDown': move(1, e.shiftKey); return true;
        case 'ArrowUp': move(-1, e.shiftKey); return true;
        case 'PageDown': move(page, e.shiftKey); return true;
        case 'PageUp': move(-page, e.shiftKey); return true;
        case 'Home': move('home', e.shiftKey); return true;
        case 'End': move('end', e.shiftKey); return true;
        case 'Enter': { const f = sel.focus ? byPath.get(sel.focus) : undefined; if (f) open(f); return true; }
        case 'Backspace': if (p.folder.canUp) p.onUp(); return true;
        case 'Delete': if (selected.length) p.onDelete(selected); return true;
        case 'F2': { const f = (sel.focus ? byPath.get(sel.focus) : undefined) ?? selected[0]; if (f) p.onRename(f); return true; }
        case 'F5': p.onRefresh(); return true;
        case 'a': case 'A': if (mod) { setSel(selectAll(order)); return true; } return false;
        case 'x': case 'X': if (mod && !e.shiftKey && !e.altKey) { if (selected.length) p.onCut(selected); return true; } return false;
        case 'v': case 'V': if (mod && !e.shiftKey && !e.altKey) { p.onPaste(); return true; } return false;
        case 'Escape': if (sel.paths.length) { setSel(EMPTY_SELECTION); return true; } if (isFiltering) { endFilter(); return true; } return false;
        case 'F4': if (!mod && !e.altKey && !e.shiftKey) { setEditingPath(true); return true; } return false;
        case 'l': case 'L': if (mod && !e.shiftKey && !e.altKey) { setEditingPath(true); return true; } return false;
        case 'd': case 'D': if (e.altKey && !mod && !e.shiftKey) { setEditingPath(true); return true; } return false;
        case 'ContextMenu': menuAtFocus(); return true;
        case 'F10': if (e.shiftKey) { menuAtFocus(); return true; } return false;
        default: return false;
      }
    })();
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };

  const onRowClick = (e: MouseEvent, entry: PaneEntry) => {
    if (entry.unsafeName) return;
    setSel((s) => clickSelect(s, order, entry.path, { shift: e.shiftKey, toggle: e.ctrlKey || e.metaKey }));
  };
  /** A right click on an entry selects it first (unless it is selected); one on the empty list or on an entry that cannot be
   *  selected (an unsafe name) shows the menu of the folder. */
  const onRowMenu = (e: MouseEvent, entry: PaneEntry | null) => {
    e.preventDefault();
    let items: MenuItem[];
    if (entry && !entry.unsafeName) {
      const chosen = sel.paths.includes(entry.path) ? selected : [entry];
      if (!sel.paths.includes(entry.path)) setSel(clickSelect(sel, order, entry.path));
      items = p.menu('entries', chosen);
    } else items = p.menu('empty', []);
    if (items.length) openMenu(e.clientX, e.clientY, items);
  };
  /** The empty part of the list: anything in it but an entry or ".." (the list itself, the empty-folder note, the row gaps). */
  const onEmptyPart = (e: MouseEvent) => !(e.target as Element).closest('.sftp-row, .sftp-uprow');

  // ── marquee (rubber band) ──
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);
  /** What a marquee in progress reads (its window listeners outlive the render that started it). */
  const latest = useRef({ rows, order, offset, sel });
  latest.current = { rows, order, offset, sel };
  const endMarquee = useRef<(() => void) | null>(null);
  /** A marquee just ended: the click of its release selects nothing. */
  const swallowClick = useRef(false);
  useEffect(() => () => endMarquee.current?.(), []);

  /** A press outside the entries' names: a plain click on the empty list clears the selection (one on a row's other
   *  columns selects it on click); moving past the slop draws the marquee. */
  const onListMouseDown = (e: MouseEvent) => {
    const el = list.current;
    if (e.button !== 0 || !el || (e.target as Element).closest(DRAG_HANDLE)) return;
    const box = el.getBoundingClientRect();
    if (e.clientX >= box.left + el.clientWidth || e.clientY >= box.top + el.clientHeight) return; // a scroll bar
    const add = e.ctrlKey || e.metaKey;
    if (onEmptyPart(e) && !add) setSel(EMPTY_SELECTION);
    e.preventDefault(); // no text selection and no entry drag from here
    el.focus({ preventScroll: true });
    endMarquee.current?.();
    const base = add ? latest.current.sel : EMPTY_SELECTION;
    /** A pointer position in the list's content coordinates (scroll included), clamped to the content. */
    const point = (x: number, y: number) => {
      const r = el.getBoundingClientRect();
      return { x: Math.max(0, Math.min(el.scrollWidth, x - r.left + el.scrollLeft)), y: Math.max(0, Math.min(el.scrollHeight, y - r.top + el.scrollTop)) };
    };
    const start = point(e.clientX, e.clientY);
    const pressX = e.clientX, pressY = e.clientY;
    let last = { x: pressX, y: pressY };
    let active = false;
    let frame = 0;
    const update = () => {
      const now = point(last.x, last.y);
      setMarquee({ left: Math.min(start.x, now.x), top: Math.min(start.y, now.y), width: Math.abs(now.x - start.x), height: Math.abs(now.y - start.y) });
      const { rows: shown, order: ids, offset: above } = latest.current;
      const span = marqueeRows(start.y, now.y, above, ROW_HEIGHT, shown.length);
      const hit = span ? shown.slice(span.first, span.last + 1).filter((r) => !r.unsafeName).map((r) => r.path) : [];
      setSel(marqueeSelect(base, ids, hit, add));
    };
    // Near the top or bottom edge the list scrolls (faster the further out) and the band grows with it.
    const scroll = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const upper = r.top + MARQUEE_EDGE, lower = r.top + el.clientHeight - MARQUEE_EDGE;
      const d = last.y < upper ? last.y - upper : last.y > lower ? last.y - lower : 0;
      if (!d) return;
      const before = el.scrollTop;
      el.scrollTop += Math.max(-40, Math.min(40, Math.round(d / 2))) || Math.sign(d);
      if (el.scrollTop === before) return;
      update();
      frame = requestAnimationFrame(scroll);
    };
    const onMove = (ev: globalThis.MouseEvent) => {
      last = { x: ev.clientX, y: ev.clientY };
      if (!active && Math.hypot(ev.clientX - pressX, ev.clientY - pressY) < MARQUEE_SLOP) return;
      active = true;
      update();
      if (!frame) frame = requestAnimationFrame(scroll);
    };
    const finish = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', finish);
      cancelAnimationFrame(frame);
      endMarquee.current = null;
      setMarquee(null);
    };
    const onUp = () => {
      if (active) { swallowClick.current = true; setTimeout(() => { swallowClick.current = false; }); }
      finish();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', finish);
    endMarquee.current = finish;
  };

  // ── drag and drop ──
  // The entries of an in-app drag stay in `activeDrag`; the drag data carries only its nonce (see resolveDrop).
  const onDragStart = (e: DragEvent, entry: PaneEntry) => {
    if (entry.unsafeName) { e.preventDefault(); return; }
    const paths = sel.paths.includes(entry.path) ? sel.paths : [entry.path];
    if (!sel.paths.includes(entry.path)) setSel(clickSelect(sel, order, entry.path));
    activeDrag = { side: p.side, paths: [...paths], nonce: crypto.randomUUID() };
    e.dataTransfer.setData(SFTP_DRAG_MIME, activeDrag.nonce);
    e.dataTransfer.effectAllowed = 'copyMove';
  };
  /** The folder element under the pointer (a folder row, a path segment, ".."), or null. */
  const folderUnder = (e: DragEvent): string | null => (e.target as HTMLElement).closest<HTMLElement>('[data-folder-path]')?.dataset.folderPath ?? null;
  /** A drag from this pane moves onto one of its folders, never onto the shown folder itself or onto a dragged entry. */
  const moveTarget = (e: DragEvent): string | null => {
    const target = folderUnder(e);
    if (target === null || target === p.folder.path || !activeDrag || activeDrag.side !== p.side) return null;
    return activeDrag.paths.includes(target) ? null : target;
  };
  /** An in-app drag from the other pane, or files from the OS; custom data without an in-app drag behind it never counts. */
  const accepts = (e: DragEvent): boolean => {
    if (p.dropDisabled || p.folder.path === null) return false;
    const types = Array.from(e.dataTransfer.types);
    if (types.includes(SFTP_DRAG_MIME) && activeDrag) return activeDrag.side !== p.side || moveTarget(e) !== null;
    return types.includes('Files');
  };
  const targetOf = (e: DragEvent): string => folderUnder(e) ?? p.folder.path ?? '';
  const onDragOver = (e: DragEvent) => {
    if (!accepts(e)) { if (over !== null && activeDrag?.side === p.side) setOver(null); return; }
    e.preventDefault();
    const moving = activeDrag?.side === p.side;
    e.dataTransfer.dropEffect = moving ? 'move' : 'copy';
    const target = moving ? moveTarget(e)! : targetOf(e);
    if (over !== target) setOver(target);
  };
  const onDrop = (e: DragEvent) => {
    const ok = accepts(e);
    const active = activeDrag;
    const target = active?.side === p.side ? moveTarget(e) : targetOf(e);
    activeDrag = null;
    setOver(null);
    if (!ok || target === null) return;
    e.preventDefault();
    const raw = e.dataTransfer.getData(SFTP_DRAG_MIME);
    const moved = resolveMove(active, raw, p.side);
    if (moved) { p.onMoveEntries(moved, target); return; }
    const payload = resolveDrop(active, raw, p.side);
    if (payload) { p.onDropEntries(payload, target); return; }
    if (active) return;
    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;
    void window.mc.pathsForFiles(files).then((all) => {
      const paths = all.filter(Boolean);
      if (paths.length) p.onDropFiles(paths, target);
    }, () => undefined);
  };

  const f = p.folder;
  const say = (text: { key: MessageKey; params: MessageParams }) => tr(text.key, text.params);
  const { columns, tracks } = fitColumns(extra, view.width - (p.send ? parseInt(SEND_TRACK) : 0));
  const tracksStyle = { gridTemplateColumns: p.send ? `${tracks} ${SEND_TRACK}` : tracks };
  const toggleExtra = (column: ExtraColumn) => {
    const next = toggleColumn(extra, column);
    setExtra(next);
    try { localStorage.setItem(columnsKey(p.side), JSON.stringify(next)); } catch { /* the columns of this session stay */ }
  };
  const own: PaneOwnActions = {
    filter: () => startFilter(),
    columns: extraColumnsOf(p.side).map((c) => ({ id: `column-${c}`, label: tr(COLUMN_LABEL[c]), checked: extra.includes(c), onSelect: () => toggleExtra(c) })),
  };
  // The menu opens whenever it has something to offer (a session whose start folder could not be listed still has Disconnect).
  const moreItems = p.placeholder ? [] : p.menu('toolbar', selected, own);
  const empty = !rows.length && !f.loading && f.path !== null && !f.error;
  return (
    <section data-testid={`sftp-pane-${p.side}`} className={cx('sftp-pane', p.isAway && 'away')} aria-label={p.label}
      onDragOver={onDragOver} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }} onDrop={onDrop}
      onMouseUp={(e) => {
        if (e.button !== MOUSE_BACK && e.button !== MOUSE_FORWARD) return;
        e.preventDefault();
        if (e.button === MOUSE_BACK ? f.canBack : f.canForward) (e.button === MOUSE_BACK ? p.onBack : p.onForward)();
      }}>
      <div data-testid="sftp-pane-head" className="sftp-pane-head">
        {p.name}
        {p.placeholder ? <><span className="grow" />{p.headEnd}</> : (
          <div data-testid="sftp-pathbar" className="sftp-pathbar">
            <IconButton icon="arrow-left" size="sm" label={tr('Wstecz')} disabled={!f.canBack} onClick={p.onBack} />
            <IconButton icon="arrow-up" size="sm" label={tr('W górę')} disabled={!f.canUp} onClick={p.onUp} />
            {isFiltering
              ? <SearchField testId="sftp-filter" className="sftp-filter" ref={filterInput} value={filter} placeholder={tr('Filtruj')} aria-label={tr('Filtruj')} onChange={setFilter} onClear={endFilter} onKeyDown={onFilterKey} onBlur={() => { if (!filter) setFiltering(false); }} />
              : <PathBar side={p.side} label={p.label} path={f.path} crumbs={p.crumbs} over={over} input={p.pathInput} editing={editingPath} onEditing={setEditingPath}
                  onOpen={p.onOpen} onSelect={setPendingSelect} onDone={() => list.current?.focus({ preventScroll: true })} />}
            <MoreButton testId="sftp-more" size="sm" items={moreItems} />
          </div>
        )}
      </div>
      {p.placeholder ?? (
        <div className="sftp-table">
          <div data-testid="sftp-columns" id={`${id}-head`} className="sftp-row sftp-columns" role="row" style={{ ...tracksStyle, width: view.width || undefined }}>
            {columns.map((c) => (
              <span key={c} role="columnheader" className={`sftp-col-${c}`} aria-sort={sort.key === c ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                <Button variant="ghost" size="sm" iconRight={sort.key === c ? 'chevron-down' : undefined} testId={`sftp-col-${c}`} onClick={() => setSort((s) => toggleSort(s, c))}>{tr(COLUMN_LABEL[c])}</Button>
              </span>
            ))}
          </div>
          <div ref={list} data-testid="sftp-list" className={`sftp-list${over === f.path ? ' drop' : ''}${f.loading && f.path !== null ? ' loading' : ''}`} role="grid" aria-label={p.label} aria-owns={`${id}-head`} aria-activedescendant={focusIndex >= 0 ? `${id}-${focusIndex}` : undefined} aria-multiselectable tabIndex={0} aria-busy={f.loading}
            aria-rowcount={rows.length || undefined} onKeyDown={onKeyDown} onScroll={(e) => { const t = e.currentTarget.scrollTop; setView((v) => (v.top === t ? v : { ...v, top: t })); }}
            onContextMenu={(e) => { if (onEmptyPart(e)) onRowMenu(e, null); }}
            onMouseDown={onListMouseDown} onClickCapture={(e) => { if (swallowClick.current) { swallowClick.current = false; e.stopPropagation(); } }}>
            {upRow && (
              <div data-testid="sftp-uprow" className={`sftp-uprow${over !== null && over === f.parentPath ? ' drop' : ''}`} role="row" title={tr('Folder nadrzędny')}
                {...(f.parentPath ? { 'data-folder-path': f.parentPath } : {})}
                onDoubleClick={p.onUp} onContextMenu={(ev) => { ev.preventDefault(); ev.stopPropagation(); }}>
                <span role="gridcell" className="sftp-col sftp-col-name"><span className="sftp-icon"><FolderIcon /></span><span className="sftp-name">..</span></span>
              </div>
            )}
            {slots.map((slot, i) => {
              if (slot.kind === 'gap') return <div key={`gap-${i}`} style={{ height: slot.rows * ROW_HEIGHT }} aria-hidden />;
              const e = rows[slot.index];
              const on = sel.paths.includes(e.path);
              const folder = isFolderLike(e) && !e.unsafeName;
              const kind = kindLabel(e);
              return (
                <div key={e.path || `unsafe-${slot.index}`} id={`${id}-${slot.index}`} data-testid={`sftp-row-${p.side}-${e.name}`} data-state={p.cutPaths?.has(e.path) ? 'cut' : undefined} role="row" aria-rowindex={slot.index + 1} aria-selected={on}
                  style={tracksStyle} className={`sftp-row${on ? ' on' : ''}${sel.focus === e.path ? ' focus' : ''}${e.unsafeName ? ' unsafe' : ''}${over === e.path && folder ? ' drop' : ''}${p.cutPaths?.has(e.path) ? ' cut' : ''}`}
                  data-path={e.path} data-name={e.name} {...(folder ? { 'data-folder-path': e.path } : {})}
                  draggable={!e.unsafeName} onDragStart={(ev) => onDragStart(ev, e)} onDragEnd={() => { activeDrag = null; setOver(null); }}
                  onClick={(ev) => onRowClick(ev, e)} onDoubleClick={() => open(e)} onContextMenu={(ev) => { ev.stopPropagation(); onRowMenu(ev, e); }}
                  title={e.unsafeName ? tr('Nazwa, której nie można bezpiecznie zapisać w tym miejscu') : undefined}>
                  <span role="gridcell" className="sftp-col sftp-col-name">
                    <span className="sftp-icon">{isFolderLike(e) ? <FolderIcon /> : <FileIcon name={e.name} />}</span>
                    <span className="sftp-name">{e.name}</span>
                    {e.kind === 'symlink' && <span className="sftp-link" title={tr('Dowiązanie')}><Icon name="link" size={12} /></span>}
                  </span>
                  {columns.map((c) => {
                    switch (c) {
                      case 'mtime': return <span key={c} role="gridcell" className="sftp-col sftp-col-mtime" title={e.mtime ? longDates.format(e.mtime) : undefined}>{e.mtime ? dates.format(e.mtime) : ''}</span>;
                      case 'size': return <span key={c} role="gridcell" className="sftp-col sftp-col-size">{isFolderLike(e) || e.kind === 'other' ? '' : formatBytes(e.size, language)}</span>;
                      case 'kind': return <span key={c} role="gridcell" className="sftp-col sftp-col-kind">{tr(kind.key, kind.params)}</span>;
                      case 'permissions': return <span key={c} role="gridcell" data-testid="sftp-col-permissions" className="sftp-col sftp-col-permissions">{e.permissions}</span>;
                      case 'owner': return <span key={c} role="gridcell" className="sftp-col sftp-col-owner">{e.owner ?? ''}</span>;
                      default: return null;
                    }
                  })}
                  {p.send && !e.unsafeName && (
                    <span role="gridcell" className="sftp-row-send" onClick={(ev) => ev.stopPropagation()} onDoubleClick={(ev) => ev.stopPropagation()} onMouseDown={(ev) => ev.stopPropagation()}>
                      <IconButton icon={p.send.icon} size="sm" tabIndex={-1} testId="sftp-row-send" label={`${p.send.hint}: ${e.name}`} onClick={() => p.send!.run(on ? selected : [e])} />
                    </span>
                  )}
                </div>
              );
            })}
            {empty && <div className="sftp-empty-list">{filter ? tr('Brak wyników dla filtra') : tr('Folder jest pusty')}</div>}
            {marquee && <div className="sftp-marquee" style={marquee} aria-hidden />}
          </div>
          <FootBar testId="sftp-status" className="sftp-foot"
            count={<span role="status">{f.error ? <span data-testid="sftp-error" className="sftp-error">{f.error}</span>
              : f.loading ? tr('Wczytywanie…')
                : [say(itemsText(rows.length)), ...(selected.length ? [say(selectedText(selected.length))] : []), ...(f.truncated ? [tr('Lista jest niepełna (za dużo elementów)')] : [])].join(' · ')}</span>}>
            {p.footEnd}
            {p.send && selected.length > 0 && <Button variant="primary" size="sm" testId="sftp-send" title={p.send.hint} onClick={() => p.send!.run(selected)}>{p.send.label}</Button>}
          </FootBar>
        </div>
      )}
    </section>
  );
}
