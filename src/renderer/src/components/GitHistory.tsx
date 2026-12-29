import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { formatAgo } from '../../../shared/i18n';
import { GIT_LOG_PAGE, layoutGraph, type GitCommit, type GitCommitDetails, type GitRef, type GraphRow } from '../../../shared/git';
import type { Language } from '../../../shared/languages';
import { rowSlots, rowWindow, type RowWindow } from '../../../shared/virtualRows';
import { useI18n } from '../i18n';
import { recallRepo, rememberRepo } from '../git/repoMemory';
import { openDiffTab } from '../files';
import { baseName, chipRefs, dirName, letterOf } from '../../../shared/gitUi';
import { FileIcon } from './FileIcon';
import { branchLine, GitGraph, GRAPH_ROW, graphLanes } from './GitGraph';
import { Badge, Button, Callout, EmptyState, Icon, IconButton, openMenu, SearchField } from '../ui';
import './gitPanel.css';

/** Loaded rows stop here: the list stays light, a filter or the search finds older commits. */
const MAX_LOADED = 3000;
/** Rows rendered above and below the visible ones (every row is GRAPH_ROW px high, see .git-rows in gitPanel.css). */
const OVERSCAN = 12;

/**
 * `historyKey` changes when HEAD or the branches moved (the list then starts again); `initial`: the repository has no commit yet;
 * `all`: the commits of every branch, not only of the current one; `folder` names the folder in repoMemory.
 */
interface Props {
  projectId: string; folder: string; historyKey: string; initial: boolean; opts: { worktree?: string }; nonce: number;
  all: boolean; collapsed?: boolean; onToggle?(): void; height?: number | null;
}

/** The History section: commits in pages of 50 (loaded while scrolling), a thin graph, a search, and the details of one commit. */
export function GitHistory({ projectId, folder, historyKey, initial, opts, nonce, all, collapsed = false, onToggle, height = null }: Props) {
  const { tr, language, errorText } = useI18n();
  /** The first page as it was the last time, until it is read again. */
  const [remembered, setRemembered] = useState(() => (all ? undefined : recallRepo(folder)?.log));
  const [commits, setCommits] = useState<GitCommit[]>(remembered?.commits ?? []);
  const [hasMore, setHasMore] = useState(remembered?.hasMore ?? false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The text of the search field, kept while a commit's details are shown (the field itself is HistorySearch). */
  const searchText = useRef('');
  const [query, setQuery] = useState('');
  const [isSearching, setSearching] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<GitCommit | null>(null);
  const sequence = useRef(0);
  const loadingMore = useRef(false);
  const worktree = opts.worktree;

  // The first page again whenever HEAD moved, an operation finished or the filter changed.
  const key = `${historyKey}:${nonce}:${query}:${all}:${worktree ?? ''}`;
  useEffect(() => {
    const mine = ++sequence.current;
    loadingMore.current = false;
    setLoading(true);
    window.mc.git.log(projectId, { skip: 0, count: GIT_LOG_PAGE, ...(query ? { search: query } : {}), ...(all ? { all: true } : {}), ...(worktree ? { worktree } : {}) })
      .then((r) => {
        if (mine !== sequence.current) return;
        if (r.ok) {
          setCommits(r.data.commits); setHasMore(r.data.hasMore); setError(null);
          if (!query && !all) rememberRepo(folder, { log: r.data });
        }
        else { setError(r.error); setCommits([]); setHasMore(false); }
      })
      .catch((e) => { if (mine === sequence.current) setError(String(e)); })
      .finally(() => { if (mine === sequence.current) { setLoading(false); setRemembered(undefined); } });
  }, [key, projectId, folder, query, all, worktree]);

  const loadMore = useCallback(() => {
    // While the first page is read again there is nothing to add to: that answer starts the list anew.
    if (loading || loadingMore.current || !hasMore || commits.length >= MAX_LOADED) return;
    loadingMore.current = true;
    const mine = sequence.current;
    window.mc.git.log(projectId, { skip: commits.length, count: GIT_LOG_PAGE, ...(query ? { search: query } : {}), ...(all ? { all: true } : {}), ...(worktree ? { worktree } : {}) })
      .then((r) => {
        if (mine !== sequence.current) return;
        if (r.ok) { setCommits((prev) => [...prev, ...r.data.commits]); setHasMore(r.data.hasMore); }
        else setError(r.error);
      })
      .catch((e) => setError(String(e)))
      .finally(() => { loadingMore.current = false; });
  }, [projectId, commits.length, hasMore, loading, query, all, worktree]);

  const rows = useMemo(() => layoutGraph(commits), [commits]);
  const lanes = useMemo(() => graphLanes(rows), [rows]);
  const own = useMemo(() => branchLine(commits), [commits]);
  // Filters hide commits, so the graph of a filtered list would show lanes that do not connect: only the full history draws it.
  const graph = !query;

  // Only the rows in view (plus OVERSCAN) are rendered; the others are spacers of the same height.
  const logRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<RowWindow>({ start: 0, end: 2 * OVERSCAN });
  const [focusedHash, setFocusedHash] = useState<string | null>(null);
  const measure = useCallback(() => {
    const log = logRef.current;
    const list = rowsRef.current;
    if (!log || !list) return;
    const offset = list.getBoundingClientRect().top - log.getBoundingClientRect().top + log.scrollTop;
    const next = rowWindow(log.scrollTop - offset, log.clientHeight, GRAPH_ROW, commits.length, OVERSCAN);
    setView((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, [commits.length]);
  useLayoutEffect(measure, [measure, collapsed, selected, error, loading]);
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const observer = new ResizeObserver(measure);
    observer.observe(log);
    return () => observer.disconnect();
  }, [measure, collapsed, selected]);
  const focusedIndex = focusedHash ? commits.findIndex((c) => c.hash === focusedHash) : -1;
  const slots = rowSlots(view, commits.length, focusedIndex >= 0 ? [focusedIndex] : []);

  // The height set with the splitter holds for the list and for a commit's details alike (1.0.9: the details took the default
  // 45 % split, so opening a commit moved the History header away from where the user had dragged it).
  const sized = !collapsed && !!height;
  const sizeStyle = sized ? { flex: `0 1 ${height}px` } : undefined;

  const endSearch = () => { setSearching(false); searchText.current = ''; setQuery(''); };

  if (selected) return <GitCommitView projectId={projectId} commit={selected} opts={opts} sized={sized} style={sizeStyle} onBack={() => setSelected(null)} />;

  return (
    <section data-testid="git-history" data-state={collapsed ? 'collapsed' : 'open'} className={`git-history ${collapsed ? 'collapsed' : sized ? 'sized' : ''}`} aria-label={tr('Historia')} style={sizeStyle}>
      {/* The whole header toggles the section (the button is its keyboard handle); the buttons on the right stop the click. */}
      <div data-testid="git-history-head" className={onToggle ? 'git-pane-head is-toggle' : 'git-pane-head'} onClick={onToggle}>
        {onToggle
          ? <Button variant="ghost" size="sm" icon={collapsed ? 'chevron-right' : 'chevron-down'} className="git-pane-toggle" aria-expanded={!collapsed} title={collapsed ? tr('Rozwiń historię') : tr('Zwiń historię')}>{tr('Historia')}</Button>
          : <span className="git-pane-title">{tr('Historia')}</span>}
        <span className="git-pane-actions" onClick={(e) => e.stopPropagation()}>
          {!collapsed && <IconButton ref={searchButton} icon="search" size="sm" testId="git-search-open" label={tr('Szukaj w historii')} aria-expanded={isSearching} onClick={() => { if (isSearching) endSearch(); else setSearching(true); }} />}
        </span>
      </div>
      {!collapsed && <>
      {isSearching && <HistorySearch initial={searchText.current} onText={(text) => { searchText.current = text; }} onQuery={setQuery} onClose={() => { endSearch(); searchButton.current?.focus(); }} />}
      <div
        ref={logRef}
        data-testid="git-log"
        className="git-log"
        onScroll={(e) => { const el = e.currentTarget; measure(); if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) loadMore(); }}
      >
        {error && <Callout tone="danger" className="git-callout">{errorText(error)}</Callout>}
        {!error && !loading && !commits.length && (query
          ? <EmptyState icon="search" title={tr('Nic nie znaleziono.')} />
          : <EmptyState title={initial ? tr('Repozytorium nie ma jeszcze commitów.') : tr('Brak commitów.')} />)}
        <div ref={rowsRef} className="git-rows">
          {slots.map((slot) => slot.kind === 'gap'
            ? <div key={`gap:${slots.indexOf(slot)}`} style={{ height: slot.rows * GRAPH_ROW }} aria-hidden />
            : <CommitRow key={commits[slot.index].hash} commit={commits[slot.index]} row={graph ? rows[slot.index] : undefined} lanes={lanes} own={own}
                language={language} onSelect={setSelected} onFocusRow={setFocusedHash} />)}
        </div>
        {loading && !remembered && <p className="git-note">{tr('Wczytywanie…')}</p>}
        {!loading && hasMore && <Button size="sm" className="git-more" onClick={loadMore}>{tr('Wczytaj więcej')}</Button>}
      </div>
      </>}
    </section>
  );
}

/** The search field: its text lives here, so typing re-renders only the field; the query follows 300 ms after the last key. */
function HistorySearch({ initial, onText, onQuery, onClose }: { initial: string; onText(text: string): void; onQuery(query: string): void; onClose(): void }) {
  const { tr } = useI18n();
  const [search, setSearch] = useState(initial);
  useEffect(() => {
    onText(search);
    const timer = window.setTimeout(() => onQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="git-search">
      <SearchField data-testid="git-search" autoFocus={!initial} value={search} placeholder={tr('Szukaj w historii')} aria-label={tr('Szukaj w historii')} onChange={setSearch}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }} />
    </div>
  );
}

/** One history row (memoized: scrolling renders only the rows that come into view). */
const CommitRow = memo(function CommitRow({ commit, row, lanes, own, language, onSelect, onFocusRow }: {
  commit: GitCommit; row: GraphRow | undefined; lanes: number; own: ReadonlySet<string>; language: Language;
  onSelect(commit: GitCommit): void; onFocusRow(hash: string | null): void;
}) {
  const { tr } = useI18n();
  const { shown, more } = chipRefs(commit.refs);
  return (
    <div
      data-testid={`git-commit-${commit.hash}`}
      className="ui-row git-commit"
      role="button"
      tabIndex={0}
      // The tooltip is built when the pointer arrives, so its relative time is current although the row is memoized.
      onMouseEnter={(e) => { e.currentTarget.title = `${commit.subject}\n${commit.short} · ${commit.author} · ${formatAgo(language, commit.at * 1000)}`; }}
      onClick={() => onSelect(commit)}
      onKeyDown={(e) => { if (e.key === 'Enter') onSelect(commit); }}
      onFocus={() => onFocusRow(commit.hash)}
      onBlur={() => onFocusRow(null)}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          { id: 'details', label: tr('Pokaż szczegóły'), icon: 'eye', onSelect: () => onSelect(commit) },
          { id: 'copy-hash', label: tr('Kopiuj hash'), icon: 'copy', onSelect: () => window.mc.clipboardWrite(commit.hash) },
        ]);
      }}
    >
      {row && <GitGraph row={row} lanes={lanes} hash={commit.hash} own={own} />}
      <div className="git-commit-text">
        <div data-testid="git-subject" className="git-commit-subject">
          <span className="git-subject-text">{commit.subject}</span>
          <span className="git-chips">
            {shown.map((ref) => <RefChip key={`${ref.kind}:${ref.name}`} gitRef={ref} />)}
            {more > 0 && <Badge title={commit.refs.map((ref) => ref.name).join('\n')}>+{more}</Badge>}
          </span>
        </div>
      </div>
    </div>
  );
});

/** A branch or tag of a commit: local branches and tags show their name, remote ones only a cloud (the name is in the tooltip). */
function RefChip({ gitRef }: { gitRef: GitRef }) {
  if (gitRef.kind === 'remote') return <Icon name="cloud" size={12} className="git-ref-remote" title={gitRef.name} />;
  return <Badge icon={gitRef.kind === 'tag' ? 'tag' : 'branch'} className={gitRef.current ? 'git-ref is-current' : 'git-ref'} title={gitRef.name}>{gitRef.name}</Badge>;
}

/** One commit: message, stats and its files (a click on a file opens the diff). */
function GitCommitView({ projectId, commit, opts, sized, style, onBack }: {
  projectId: string; commit: GitCommit; opts: { worktree?: string }; sized: boolean; style?: CSSProperties; onBack(): void;
}) {
  const { tr, language, errorText } = useI18n();
  const [details, setDetails] = useState<GitCommitDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const worktree = opts.worktree;

  useEffect(() => {
    let cancelled = false;
    window.mc.git.show(projectId, { hash: commit.hash, ...(worktree ? { worktree } : {}) })
      .then((r) => { if (cancelled) return; if (r.ok) setDetails(r.data); else setError(r.error); })
      .catch((e) => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, [projectId, commit.hash, worktree]);

  const { shown } = chipRefs(commit.refs, 8);
  return (
    <section data-testid="git-details" className={`git-history git-details${sized ? ' sized' : ''}`} aria-label={tr('Szczegóły commita')} style={style}>
      <div className="git-pane-head is-toggle" onClick={onBack}>
        <Button variant="ghost" size="sm" icon="chevron-left" className="git-pane-toggle">{tr('Historia')}</Button>
      </div>
      <div className="git-details-body">
        <div className="git-details-subject">{commit.subject}</div>
        <div className="git-commit-meta" title={commit.hash}>{commit.short} · {commit.author} · {formatAgo(language, commit.at * 1000)}</div>
        {shown.length > 0 && <div className="git-details-chips">{shown.map((ref) => <RefChip key={`${ref.kind}:${ref.name}`} gitRef={ref} />)}</div>}
        {error && <Callout tone="danger" className="git-callout">{errorText(error)}</Callout>}
        {!details && !error && <p className="git-note">{tr('Wczytywanie…')}</p>}
        {details && (
          <>
            {details.message.includes('\n') && <pre className="git-message">{details.message.split('\n').slice(1).join('\n').trim()}</pre>}
            <div className="git-stats">
              {tr('Pliki: {count}', { count: details.files.length + (details.filesTruncated ? 1 : 0) })}{details.filesTruncated ? '+' : ''}
              {' · '}<span className="git-added">+{details.added}</span> <span className="git-deleted">-{details.deleted}</span>
            </div>
            <div className="git-files">
              {details.files.map((file) => {
                const letter = letterOf(file.status);
                return (
                  <div
                    key={`${file.status}:${file.path}`}
                    data-testid="git-details-file"
                    className={`ui-row git-file git-row ${letter.letter === 'D' ? 'deleted' : ''}`}
                    role="button"
                    tabIndex={0}
                    title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                    // A single click opens the diff in the preview tab, a double click keeps it (like VS Code's timeline).
                    onClick={(e) => openDiffTab(projectId, { source: 'commit', hash: commit.hash, path: file.path, ...(file.origPath ? { oldPath: file.origPath } : {}), ...(worktree ? { worktree } : {}) }, e.detail >= 2 ? 'keep' : 'preview')}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLElement).click(); }}
                  >
                    <FileIcon name={file.path} />
                    <span className="git-file-name"><span className="git-file-base">{baseName(file.path)}</span><span className="git-file-dir">{dirName(file.path)}</span></span>
                    <span className="git-file-stat">{file.added === null ? 'bin' : <><span className="git-added">+{file.added}</span> <span className="git-deleted">-{file.deleted}</span></>}</span>
                    <span className={`git-letter ${letter.cls}`} title={tr(letter.title)}>{letter.letter}</span>
                  </div>
                );
              })}
              {details.filesTruncated && <p className="git-note">{tr('Pokazano pierwsze {count} plików.', { count: details.files.length })}</p>}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
