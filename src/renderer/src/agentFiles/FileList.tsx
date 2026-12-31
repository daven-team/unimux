/**
 * The files as rows or as tiles. Only what is on the screen is drawn, and the one the keyboard is on. The arrows walk the files,
 * Enter shows one, the menu key or Shift+F10 opens its menu, Delete removes it.
 */
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { AgentFile } from '../../../shared/agentFiles';
import { formatBytes } from '../../../shared/sftpView';
import { variableRowWindow } from '../../../shared/virtualRows';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { useConfirm } from '../ui/ConfirmDialog';
import { openMenu, openMenuAt } from '../ui/ContextMenu';
import { cx } from '../ui/cx';
import { IconButton } from '../ui/IconButton';
import { fileMenu, forgetFile } from './fileActions';
import { fileRows, isPicture, nextFile, type FileGroup } from './fileRows';
import { FileThumb } from './FileThumb';
import { readMore, useFilesUi } from './filesUi';

const HEAD_H = 40;
const ROW_H = 52;
const TILE_H = 188;
/** The narrowest a tile gets, with the room beside it. */
const TILE_W = 176;
/** How many rows before its end the list asks for more. */
const AHEAD = 12;

const capital = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** "Dzisiaj", "Wczoraj", "W tym tygodniu", "Listopad 2026": the words for days and months are those of the system. */
function useGroupName(): (group: FileGroup) => string {
  const { tr, language } = useI18n();
  return (group) => {
    if (group === 'week') return tr('W tym tygodniu');
    if (group === 'today' || group === 'yesterday') return capital(new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(group === 'today' ? 0 : -1, 'day'));
    const [year, month] = group.split('-').map(Number);
    return capital(new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric' }).format(new Date(year, month, 1)));
  };
}

/** The hour of a file of the last days, the day of an older one. */
function timeText(at: number, now: number, language: string): string {
  const isFresh = now - at < 6 * 86_400_000 && at <= now;
  const day = new Date(at);
  const isToday = day.toDateString() === new Date(now).toDateString();
  const options: Intl.DateTimeFormatOptions = isToday ? { hour: '2-digit', minute: '2-digit' }
    : isFresh ? { weekday: 'short', hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'short', ...(day.getFullYear() !== new Date(now).getFullYear() && { year: 'numeric' }) };
  return new Intl.DateTimeFormat(language, options).format(day);
}

interface EntryProps { file: AgentFile; index: number; now: number; agent: string; isTile: boolean; isActive: boolean; onFocus: () => void }

function FileEntry({ file, index, now, agent, isTile, isActive, onFocus }: EntryProps) {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  const { name, isGone } = file;
  const lost = !isGone ? null : file.from === 'project' ? tr('Nie ma go już w projekcie') : tr('Nie ma już kopii');
  const show = () => useFilesUi.setState({ shownId: file.id });
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    openMenu(e.clientX, e.clientY, fileMenu(file, confirm));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      openMenuAt(e.currentTarget, fileMenu(file, confirm));
    } else if (e.key === 'Delete' && !e.repeat) {
      e.preventDefault();
      void forgetFile(file, confirm);
    }
  };
  const facts = [isGone ? '' : formatBytes(file.size, language), timeText(file.at, now, language)].filter(Boolean);
  const entry = { role: 'listitem', onContextMenu, testId: `files-entry-${file.id}` } as const;
  const content = (
    <>
      <span className={cx('agent-files__thumb', isPicture(file) && !isGone && 'is-picture')} aria-hidden="true"><FileThumb file={file} /></span>
      <span className="agent-files__words">
        {/* Its area is the whole entry. */}
        <Button variant="link" className="agent-files__open" data-file-index={index} tabIndex={isActive ? 0 : -1} onClick={show} onFocus={onFocus} onKeyDown={onKeyDown}>{name}</Button>
        <span className="agent-files__from">{lost ?? (isTile ? agent : [agent, file.threadTitle].filter(Boolean).join(' · '))}</span>
      </span>
      <span className="agent-files__facts">{isTile ? facts.at(-1) : facts.map((fact, i) => <span key={i}>{fact}</span>)}</span>
      <IconButton
        icon="more-horizontal" size="sm" label={tr('Plik {name}, więcej', { name })} className="agent-files__more" tabIndex={isActive ? 0 : -1} aria-haspopup="menu"
        testId={`files-more-${file.id}`} onClick={(e) => openMenuAt(e.currentTarget, fileMenu(file, confirm))}
      />
    </>
  );
  if (isTile) return <Card padding="none" {...entry} className={cx('agent-files__entry', 'agent-files__entry--tile', isGone && 'is-lost')}><div className="agent-files__tile">{content}</div></Card>;
  const { testId, ...row } = entry;
  return <div {...row} className={cx('ui-row', 'agent-files__entry', 'agent-files__entry--row', isGone && 'is-lost')} data-testid={testId}>{content}</div>;
}

/** Where the list is in what scrolls around it, and how wide. Nothing here has a size without a layout: then a screen is assumed. */
function useScrolled(list: { current: HTMLElement | null }) {
  const [box, setBox] = useState({ top: 0, height: 900, width: 0 });
  useLayoutEffect(() => {
    const el = list.current!;
    const host = el.closest<HTMLElement>('.shell-rail-view');
    if (!host) return undefined;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const top = host.getBoundingClientRect().top - el.getBoundingClientRect().top;
      const next = { top, height: host.clientHeight || 900, width: el.clientWidth };
      setBox((old) => (old.top === next.top && old.height === next.height && old.width === next.width ? old : next));
    };
    const soon = () => { frame ||= requestAnimationFrame(measure); };
    measure();
    host.addEventListener('scroll', soon, { passive: true });
    const sizes = new ResizeObserver(soon);
    sizes.observe(host);
    sizes.observe(el);
    return () => { host.removeEventListener('scroll', soon); sizes.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  return box;
}

export function FileList({ files, agentName }: { files: readonly AgentFile[]; agentName: (agentRef: string) => string }) {
  const { tr } = useI18n();
  const isTile = useFilesUi((st) => st.layout === 'grid');
  const byName = useFilesUi((st) => st.byName);
  const readAt = useFilesUi((st) => st.readAt);
  const isMore = useFilesUi((st) => st.cursor !== null);
  const groupName = useGroupName();
  const root = useRef<HTMLDivElement>(null);
  const { top, height, width } = useScrolled(root);
  /** By its id: a new file above moves all numbers. */
  const [activeId, setActiveId] = useState<string | null>(null);
  const active = Math.max(0, files.findIndex(({ id }) => id === activeId));

  const columns = isTile ? Math.max(1, Math.floor(width / TILE_W)) : 1;
  const rows = useMemo(() => fileRows(files, columns, byName ? null : readAt), [files, columns, byName, readAt]);
  const heights = useMemo(() => rows.map((row) => (row.kind === 'head' ? HEAD_H : isTile ? TILE_H : ROW_H)), [rows, isTile]);
  const tops = useMemo(() => {
    const all = [0];
    for (const h of heights) all.push(all[all.length - 1] + h);
    return all;
  }, [heights]);
  const { start, end } = variableRowWindow(top, height, heights);
  const activeRow = rows.findIndex((row) => row.kind === 'files' && active >= row.index && active < row.index + row.files.length);
  const drawn = [...new Set([...Array.from({ length: end - start }, (_, i) => start + i), ...(activeRow < 0 ? [] : [activeRow])])].sort((a, b) => a - b);

  const isNearEnd = isMore && end >= rows.length - AHEAD;
  useLayoutEffect(() => { if (isNearEnd) void readMore(); }, [isNearEnd, files]);

  const wanted = useRef<number | null>(null);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const index = Number((e.target as HTMLElement).dataset.fileIndex ?? NaN);
    if (Number.isNaN(index) || e.ctrlKey || e.altKey || e.metaKey) return;
    const to = nextFile(e.key, index, rows, columns, files.length);
    if (to === null) return;
    e.preventDefault();
    wanted.current = to;
    setActiveId(files[to].id);
    if (to === index) focusWanted();
  };
  const focusWanted = () => {
    if (wanted.current === null) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-file-index="${wanted.current}"]`);
    wanted.current = null;
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'nearest' });
  };
  useLayoutEffect(focusWanted, [activeId]);

  return (
    <div ref={root} className={cx('agent-files__list', isTile && 'agent-files__list--tiles')} style={{ height: tops[tops.length - 1] }} role="list" aria-label={tr('Pliki')} onKeyDown={onKeyDown} data-testid="files-list">
      {drawn.map((at) => {
        const row = rows[at];
        const place = { top: tops[at], height: heights[at] };
        if (row.kind === 'head') return <h2 key={row.group} role="presentation" className="agent-files__group" style={place}>{groupName(row.group)}</h2>;
        return (
          <div key={row.files[0].id} role="presentation" className="agent-files__line" style={isTile ? { ...place, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : place}>
            {row.files.map((file, i) => (
              <FileEntry key={file.id} file={file} index={row.index + i} now={readAt} agent={agentName(file.agentRef)} isTile={isTile} isActive={row.index + i === active} onFocus={() => setActiveId(file.id)} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
