// Database tabs in the top strip (1.0.0): table data, SQL editor and DDL tabs are editor tabs (FileDocument with `db`), so
// the strip, its order, Mod+Tab, closing and drafts work as for files. What a tab shows (rows, results, its session) lives
// here, outside React, so switching tabs keeps it. Staged edits of a table tab are its draft text; a SQL tab's text is the script.
import { create } from 'zustand';
import type { DbColumn, DbConnection, DbConnectionInput, DbResult, DbObjectKind, DbSessionState, DbSort, DbTableInfo, DbTxStatus, DbValue } from '../../../shared/db';
import { DB_LIMITS } from '../../../shared/db';
import { beginsTransaction, dbTabId, editRowLabel, failedTarget, isStagedEmpty, nextSqlName, parseHistory, parseStaged, serializeStaged, stagedCount, stagedEdits, withoutSent, type DbEditTarget, type DbStaged, type DbTabRef } from '../../../shared/dbTabs';
import { DB_HISTORY_LIMITS, type DbHistoryRecord } from '../../../shared/dbHistory';
import { uid } from '../../../shared/state';
import { splitSql, type SqlDialect } from '../../../shared/dbSql';
import type { OpenMode } from '../../../shared/previewTabs';
import { activateFile, editFile, placeTab, setDbTabHooks, useFileStore, type FileDocument } from '../files';
import { tr } from '../i18n';
import { askChoice, getS } from '../store';
import { detachedWork, setDatabaseQuitWork } from '../closeGuard';
import { leaveMainViews } from '../shell/railView';
import { leaveSettings } from '../settings/openSettings';
import { detachedId, detachedWindowOf } from '../windowRole';
import { confirmCloseRedis, redisDraftTotal, redisQuitLine, redisQuitText, useRedisDrafts } from '../redis/redisDrafts';
import { adoptTabSession, connectTab, dbErrorMessage, disconnectConnection, ensureShared, exportTabSession, forgetTabSession, initDb, liveSessionsOf, onQuery, releaseTab, resultError, useDbStore, type DbSessionHandoff } from './dbClient';

// ── runtime state ───────────────────────────────────────────────────────────

export interface TableTabState {
  kind: 'table';
  sessionId: string | null;
  info: DbTableInfo | null;
  columns: DbColumn[];
  rows: DbValue[][];
  /** Where the page begins that was asked for last. */
  offset: number;
  /** Where the rows shown begin: still the page of before while another one is read, and after a read that failed. */
  rowsOffset: number;
  pageSize: number;
  sort: DbSort[];
  /** The WHERE condition of the rows shown. */
  filter: string;
  hasMore: boolean;
  loading: boolean;
  saving: boolean;
  timeMs: number | null;
  /** When the rows shown were read (Date.now()). */
  readAt?: number;
  error: string | null;
  /** The error is that there is no connection, not something about the rows. */
  offline?: boolean;
  /** The server refused the read because of what is in the filter. */
  isFilterWrong?: boolean;
  notice: string | null;
  /** The row a failed save named (highlighted, and shown when it is on the page). */
  conflict: DbEditTarget | null;
  /** Bumped after each load: the grid scrolls back to the top. */
  loads: number;
}

export interface SqlResult {
  index: number;
  start: number;
  end: number;
  columns: DbColumn[] | null;
  rows: DbValue[][];
  command: string | null;
  rowCount: number | null;
  hasMore: boolean;
  /** The statement returned more rows than were read (not a plain read: its cursor closed at once). */
  truncated?: boolean;
  /** DB_UI_MAX_ROWS rows are loaded: no more are kept in this window. */
  capped?: boolean;
  /** Its cursor was closed: no more rows can be loaded. */
  closed: boolean;
  timeMs: number | null;
  error: string | null;
  /** The error was a read-only refusal (the run may be repeated with writes allowed). */
  readOnly?: boolean;
  /** The user stopped it: its error is the word for that, whatever the server said. */
  stopped?: boolean;
  /** 1-based position of the error in the submitted text. */
  position?: number;
  /** A further result set of the statement before it (2, 3, ...: a MySQL CALL). */
  set?: number;
  loadingMore?: boolean;
}

export interface SqlTabState {
  kind: 'sql';
  sessionId: string | null;
  connecting: boolean;
  running: boolean;
  /** "Save only after a commit": every run that finds no transaction opens one first. */
  isManual?: boolean;
  queryId: string | null;
  /** The text the last run sent and where it starts in the editor. */
  runText: string;
  runOffset: number;
  results: SqlResult[];
  notices: string[];
  shown: number | 'messages';
  timeMs: number | null;
  cancelled: boolean;
  error: string | null;
}

export interface DdlTabState { kind: 'ddl'; loading: boolean; text: string; error: string | null }

export type TabState = TableTabState | SqlTabState | DdlTabState;
export const useDbTabs = create<Record<string, TabState>>(() => ({}));

const patchTab = <T extends TabState>(id: string, change: Partial<T> | ((t: T) => Partial<T>)) => useDbTabs.setState((st) => {
  const cur = st[id] as T | undefined;
  if (!cur) return st;
  return { ...st, [id]: { ...cur, ...(typeof change === 'function' ? change(cur) : change) } };
});

const newTable = (): TableTabState => ({ kind: 'table', sessionId: null, info: null, columns: [], rows: [], offset: 0, rowsOffset: 0, pageSize: 100, sort: [], filter: '', hasMore: false, loading: false, saving: false, timeMs: null, error: null, notice: null, conflict: null, loads: 0 });
const newSql = (): SqlTabState => ({ kind: 'sql', sessionId: null, connecting: false, running: false, queryId: null, runText: '', runOffset: 0, results: [], notices: [], shown: 0, timeMs: null, cancelled: false, error: null });
export function tabState<T extends TabState>(id: string, kind: T['kind']): T {
  const cur = useDbTabs.getState()[id];
  if (cur && cur.kind === kind) return cur as T;
  const fresh = (kind === 'table' ? newTable() : kind === 'sql' ? newSql() : { kind: 'ddl', loading: false, text: '', error: null }) as T;
  useDbTabs.setState((st) => ({ ...st, [id]: fresh }));
  return fresh;
}

export const docOf = (id: string): FileDocument | undefined => useFileStore.getState().documents.find((d) => d.id === id);
export const connectionOf = (ref: DbTabRef | undefined): DbConnection | undefined => (ref ? getS().dbConnections?.find((c) => c.id === ref.connectionId) : undefined);

// ── opening tabs ────────────────────────────────────────────────────────────

/** `text`: a script to begin with. It is no work of the user until they change it, so the tab remembers it (`diskText`) to close without a question. */
function openTab(ref: DbTabRef, name: string, relativePath: string, text = '', here = false, mode: OpenMode = 'keep'): string {
  initDb();
  const id = dbTabId(ref);
  // 1.0.8: the tab is in its own window: that window comes up (one tab per table, never a second copy here).
  const away = here ? undefined : detachedWindowOf(`file:${id}`);
  if (away) { window.mc.detach.focus(away.id); return id; }
  leaveSettings();
  leaveMainViews();
  placeTab(id, (): FileDocument => ({ id, projectId: '', relativePath, name, db: ref, text, savedText: '', diskText: text, status: 'ready', saving: false, error: null, wrap: false }), mode);
  activateFile(id);
  return id;
}

const connName = (connectionId: string) => getS().dbConnections?.find((c) => c.id === connectionId)?.name ?? '?';
/** The SQL a connection speaks (how its scripts split, how names are quoted). */
export const dialectOf = (connectionId: string): SqlDialect => {
  const kind = getS().dbConnections?.find((c) => c.id === connectionId)?.kind;
  return kind === 'mysql' ? 'mysql' : kind === 'sqlite' ? 'sqlite' : 'postgres';
};
/** The database part of a tab's path: MySQL without a default database shows none. */
const dbPart = (database: string) => (database ? `${database} · ` : '');

/** A table clicked once is read this much later: a click on the next one in that time reads only that one. */
export const PREVIEW_READ_MS = 150;

/** 'preview' (a single click in the tree): the preview tab, which the next thing opened that way replaces; 'keep': a tab that stays. */
export function openTableTab(connectionId: string, database: string, schema: string, table: string, objectKind: DbObjectKind, mode: OpenMode = 'keep'): string {
  const dialect = dialectOf(connectionId);
  const id = openTab({ kind: 'table', connectionId, database, schema, table, objectKind }, table, `${connName(connectionId)} · ${dialect === 'sqlite' ? table : dialect === 'mysql' ? `${schema}.${table}` : `${database} · ${schema}.${table}`}`, '', false, mode);
  if (!docOf(id)) return id; // in its own window
  const st = tabState<TableTabState>(id, 'table');
  if (st.columns.length || st.loading) return id;
  if (mode === 'keep') { void loadPage(id); return id; }
  patchTab<TableTabState>(id, { loading: true });
  setTimeout(() => { if (useDbTabs.getState()[id]) void loadPage(id); }, PREVIEW_READ_MS);
  return id;
}

export function openSqlTab(connectionId: string, database: string, text = ''): string {
  // 1.0.8: a detached window shows its one tab: a new SQL tab opens in the main window.
  if (detachedId !== null) { window.mc.detach.openInMain({ kind: 'sql', connectionId, database, text }); return ''; }
  const used = useFileStore.getState().documents.filter((d) => d.db?.kind === 'sql' && d.db.connectionId === connectionId).map((d) => d.name);
  const name = nextSqlName(used);
  const id = openTab({ kind: 'sql', connectionId, database, uid: uid() }, name, `${connName(connectionId)} · ${dialectOf(connectionId) === 'sqlite' ? '' : dbPart(database)}${name}`, text);
  tabState<SqlTabState>(id, 'sql');
  return id;
}

export function openDdlTab(connectionId: string, database: string, schema: string, name: string, objectKind: DbObjectKind, args?: string, mode: OpenMode = 'keep'): string {
  const dialect = dialectOf(connectionId);
  const id = openTab({ kind: 'ddl', connectionId, database, schema, name, objectKind, ...(args ? { args } : {}) }, name, `${connName(connectionId)} · ${dialect === 'sqlite' ? name : `${dialect === 'mysql' ? '' : `${database} · `}${schema}.${name}`} (DDL)`, '', false, mode);
  // Two clicks are one read: the text is there or on its way ("Odśwież" reads it again).
  const st = useDbTabs.getState()[id] as DdlTabState | undefined;
  if (!st || (!st.loading && !st.text)) void loadDdl(id);
  return id;
}

export async function loadDdl(id: string): Promise<void> {
  const ref = docOf(id)?.db;
  if (ref?.kind !== 'ddl') return;
  useDbTabs.setState((st) => ({ ...st, [id]: { kind: 'ddl', loading: true, text: (st[id] as DdlTabState | undefined)?.text ?? '', error: null } }));
  const s = await ensureShared(ref.connectionId, ref.database);
  if (!s.ok) { patchTab<DdlTabState>(id, { loading: false, error: s.error }); return; }
  const r = await window.mc.db.pg.ddl(s.sessionId, ref.schema, ref.name, ref.objectKind, ref.args);
  patchTab<DdlTabState>(id, r.ok ? { loading: false, text: r.value } : { loading: false, error: resultError(r, ref.connectionId) });
}

// ── table data ──────────────────────────────────────────────────────────────

export const stagedOf = (id: string): DbStaged => parseStaged(docOf(id)?.text ?? '');
export const setStaged = (id: string, staged: DbStaged): void => editFile(id, serializeStaged(staged));

/** Why a table tab cannot be edited (null: it can). */
export function readOnlyReason(ref: DbTabRef | undefined, info: DbTableInfo | null, sessionReadOnly?: boolean): string | null {
  if (ref?.kind !== 'table') return null;
  // Read-only when the saved connection or the session (it keeps the mode it connected with) says so.
  if (connectionOf(ref)?.readOnly || sessionReadOnly) return tr('To połączenie jest tylko do odczytu');
  if (ref.objectKind === 'view' || ref.objectKind === 'matview') return tr('Widoki są tylko do odczytu');
  if (info && !info.editKey) return tr('Tabela nie ma klucza głównego ani unikalnego - edycja jest wyłączona');
  return null;
}

/** The last read of each table tab: an older one that ends later changes nothing. */
const reads = new Map<string, number>();
let readCount = 0;

/** `isStepBack`: the page asked for has no rows any more, so this is the one before it. */
export async function loadPage(id: string, change: Partial<Pick<TableTabState, 'offset' | 'pageSize' | 'sort' | 'filter'>> = {}, isStepBack = false): Promise<void> {
  const ref = docOf(id)?.db;
  if (ref?.kind !== 'table') return;
  tabState<TableTabState>(id, 'table');
  patchTab<TableTabState>(id, { ...change, loading: true, error: null, offline: false, isFilterWrong: false, notice: null });
  const read = ++readCount;
  reads.set(id, read);
  const isLast = () => reads.get(id) === read && !!useDbTabs.getState()[id];
  const end = (result: Partial<TableTabState>) => { if (isLast()) patchTab<TableTabState>(id, { loading: false, ...result }); };
  const s = await ensureShared(ref.connectionId, ref.database);
  if (!s.ok) { end({ error: s.error, offline: true }); return; }
  const sid = s.sessionId;
  if (!isLast()) return;
  let st = useDbTabs.getState()[id] as TableTabState;
  if (!st.info || st.sessionId !== sid) {
    // The session is shared: another table may still be read on it.
    const info = await retryBusy(() => window.mc.db.pg.tableInfo(sid, ref.schema, ref.table), isLast);
    if (!isLast()) return;
    if (!info.ok) { end({ error: resultError(info, ref.connectionId) }); return; }
    patchTab<TableTabState>(id, { info: info.value, sessionId: sid });
    st = useDbTabs.getState()[id] as TableTabState;
  }
  const { pageSize, offset, sort, filter } = st;
  const queryId = uid();
  let columns: DbColumn[] = [];
  const rows: DbValue[][] = [];
  let failed: string | null = null;
  let isRefused = false;
  let hasMore = false;
  let timeMs: number | null = null;
  let off = () => {};
  const done = new Promise<void>((resolve) => {
    off = onQuery(queryId, (m) => {
      if (m.t === 'columns') columns = m.columns;
      else if (m.t === 'rows') rows.push(...m.rows);
      else if (m.t === 'statementEnd') { hasMore = m.hasMore; timeMs = m.timeMs; }
      else if (m.t === 'statementError') {
        failed = m.error === 'inTransaction' ? tr('Najpierw zakończ otwartą transakcję') : dbErrorMessage(m.error, m.server, ref.connectionId);
        // 42501: the rights are missing, with or without a filter.
        isRefused = m.error === 'server' && m.server?.code !== '42501';
      }
      else if (m.t === 'queryEnd') { off(); resolve(); }
    });
  });
  const r = await retryBusy(() => window.mc.db.pg.tablePage(sid, { queryId, schema: ref.schema, table: ref.table, limit: pageSize, offset, sort, ...(filter.trim() ? { filter } : {}) }), isLast);
  if (!r.ok) { off(); end({ error: resultError(r, ref.connectionId) }); return; }
  await done;
  if (failed) { end({ error: failed, isFilterWrong: isRefused && !!filter.trim() }); return; }
  // The rows of the last page were deleted: the one before it is the last now, or else the table starts over.
  if (isLast() && !rows.length && offset > 0) { await loadPage(id, { offset: isStepBack ? 0 : Math.max(0, offset - pageSize) }, true); return; }
  if (isLast()) patchTab<TableTabState>(id, (t) => ({ loading: false, columns, rows, rowsOffset: offset, hasMore, timeMs, readAt: Date.now(), loads: t.loads + 1 }));
}

/** The SQL a save would run, with the staged set it was built from (a save from the preview applies only that set). */
export async function previewStaged(id: string): Promise<{ ok: true; sql: string; staged: string } | { ok: false; error: string }> {
  const ref = docOf(id)?.db;
  const staged = stagedOf(id);
  const edits = stagedEdits(staged);
  if (ref?.kind !== 'table' || !edits.length) return { ok: false, error: tr('Brak zmian do zapisania') };
  // The shared session may have ended since the page loaded (it reconnects here, as a save does).
  const s = await ensureShared(ref.connectionId, ref.database);
  if (!s.ok) return { ok: false, error: s.error };
  const r = await retryBusy(() => window.mc.db.pg.previewEdits(s.sessionId, { schema: ref.schema, table: ref.table, edits }));
  return r.ok ? { ok: true, sql: r.value.sql, staged: serializeStaged(staged) } : { ok: false, error: resultError(r, ref.connectionId) };
}

/** A call the host answers `busy` while a page or query runs on the session: tried again for up to a minute, or until nobody waits for it. */
async function retryBusy<T>(call: () => Promise<DbResult<T>>, isWanted: () => boolean = () => true): Promise<DbResult<T>> {
  let r = await call();
  for (let i = 0; i < 60 && !r.ok && r.error === 'busy' && isWanted(); i++) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, 100 * 2 ** i)));
    if (isWanted()) r = await call();
  }
  return r;
}

/**
 * "Zapisz zmiany": every staged edit in one transaction; a conflict or a refusal keeps them all staged and names (and marks)
 * the row. Editing is off while it runs; afterwards exactly the sent edits leave the staged set. `expect`: the serialized set
 * the user confirmed (the SQL preview); a different set is not saved.
 */
export async function applyStaged(id: string, expect?: string): Promise<boolean> {
  const ref = docOf(id)?.db;
  const tab = useDbTabs.getState()[id] as TableTabState | undefined;
  if (tab?.saving) return false;
  const staged = stagedOf(id);
  const edits = stagedEdits(staged);
  if (ref?.kind !== 'table' || !edits.length) return true;
  if (expect !== undefined && serializeStaged(staged) !== expect) {
    tabState<TableTabState>(id, 'table');
    patchTab<TableTabState>(id, { error: tr('Zmiany różnią się od pokazanego SQL - otwórz podgląd ponownie'), isFilterWrong: false });
    return false;
  }
  tabState<TableTabState>(id, 'table');
  patchTab<TableTabState>(id, { saving: true, error: null, offline: false, isFilterWrong: false, notice: null, conflict: null });
  const s = await ensureShared(ref.connectionId, ref.database);
  if (!s.ok) { patchTab<TableTabState>(id, { saving: false, error: s.error, offline: true }); return false; }
  const r = await retryBusy(() => window.mc.db.pg.applyEdits(s.sessionId, { schema: ref.schema, table: ref.table, edits }));
  if (!r.ok) {
    const row = r.index !== undefined ? editRowLabel(edits[r.index]) : null;
    const error = r.error === 'conflict'
      ? tr('Wiersz {row} zmienił się lub zniknął w międzyczasie - nic nie zapisano', { row: row ?? '?' })
      : row ? `${tr('Wiersz {row}', { row })}: ${resultError(r, ref.connectionId)}` : resultError(r, ref.connectionId);
    patchTab<TableTabState>(id, { saving: false, error, conflict: failedTarget(staged, r.index) });
    return false;
  }
  setStaged(id, withoutSent(stagedOf(id), staged));
  patchTab<TableTabState>(id, { saving: false });
  await loadPage(id);
  patchTab<TableTabState>(id, { notice: tr('Zapisano zmiany: {count}', { count: r.value.affected }) });
  return true;
}

// ── SQL editor ──────────────────────────────────────────────────────────────

/**
 * The query history (1.0.6) lives in main (<data>/db/query_history.json, window.mc.db.history). The history of 1.0.0 to 1.0.5
 * (this window's storage, whole runs) moves there once, oldest first, and leaves the storage.
 */
const OLD_HISTORY_KEY = 'mc-db-history-v1';
function migrateOldHistory(): void {
  let old: ReturnType<typeof parseHistory> = {};
  try { old = parseHistory(JSON.parse(localStorage.getItem(OLD_HISTORY_KEY) ?? '{}')); } catch { /* nothing to move */ }
  try { localStorage.removeItem(OLD_HISTORY_KEY); } catch { /* storage unavailable */ }
  const live = new Set((getS().dbConnections ?? []).map((c) => c.id));
  for (const [connectionId, entries] of Object.entries(old)) {
    if (!live.has(connectionId) || !entries.length) continue;
    void window.mc.db.history.record(connectionId, entries.slice(0, DB_HISTORY_LIMITS.perRun).reverse().map((e) => ({ sql: e.sql, at: e.at, timeMs: e.timeMs, rows: null, ok: e.ok }))).catch(() => undefined);
  }
}

/** Listeners of a connection's history (the History panel loads again after a run). */
const historyListeners = new Set<(connectionId: string) => void>();
export function onHistoryChanged(fn: (connectionId: string) => void): () => void { historyListeners.add(fn); return () => { historyListeners.delete(fn); }; }
export function historyChanged(connectionId: string): void { for (const fn of historyListeners) fn(connectionId); }

/** Records the statements of a run (main keeps them unless the history is off). */
function recordHistory(connectionId: string, records: DbHistoryRecord[]): void {
  if (!records.length) return;
  // The panel reads the list again only when the statements are in it.
  void window.mc.db.history.record(connectionId, records.slice(0, DB_HISTORY_LIMITS.perRun)).catch(() => undefined).then(() => historyChanged(connectionId));
}

const queryListeners = new Map<string, () => void>();

async function sqlSession(id: string): Promise<string | null> {
  const ref = docOf(id)?.db;
  if (ref?.kind !== 'sql') return null;
  const st = tabState<SqlTabState>(id, 'sql');
  const live = st.sessionId && useDbStore.getState().sessions[st.sessionId]?.state === 'connected' ? st.sessionId : null;
  if (live) return live;
  patchTab<SqlTabState>(id, { connecting: true, error: null });
  const s = await connectTab(id, ref.connectionId, ref.database);
  patchTab<SqlTabState>(id, s.ok ? { connecting: false, sessionId: s.sessionId } : { connecting: false, error: s.error });
  return s.ok ? s.sessionId : null;
}

const BEGIN = 'BEGIN;\n';

/** Runs `sql` (a statement, the selection or the whole script; `offset`: where it starts in the editor). */
export async function runSql(id: string, sql: string, offset: number, opts: { readWrite?: boolean } = {}): Promise<void> {
  const ref = docOf(id)?.db;
  if (ref?.kind !== 'sql' || !sql.trim()) return;
  const cur = tabState<SqlTabState>(id, 'sql');
  if (cur.running) return;
  const sid = await sqlSession(id);
  // Another run may have come first while this one waited for the session.
  if (!sid || tabState<SqlTabState>(id, 'sql').running) return;
  if (cur.isManual && sqlTx(id) === 'idle' && !beginsTransaction(sql)) {
    if (!useDbStore.getState().sessions[sid]?.readOnly) {
      patchTab<SqlTabState>(id, { running: true, error: null });
      const begun = await window.mc.db.pg.transaction(sid, 'begin');
      // Without it the changes would be saved at once.
      if (!begun.ok) { patchTab<SqlTabState>(id, { running: false, error: resultError(begun, ref.connectionId) }); return; }
    } else if (opts.readWrite) {
      // Writing is allowed for this one run alone, so its transaction has to begin in it.
      sql = `${BEGIN}${sql}`;
      offset -= BEGIN.length;
    }
  }
  queryListeners.get(id)?.();
  const queryId = uid();
  const started = Date.now();
  patchTab<SqlTabState>(id, { running: true, cancelled: false, queryId, runText: sql, runOffset: offset, results: [], notices: [], shown: 0, timeMs: null, error: null });
  let pending: SqlResult[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => { timer = null; const results = pending; patchTab<SqlTabState>(id, { results: [...results] }); };
  const soon = () => { if (!timer) timer = setTimeout(flush, 60); };
  const at = (index: number) => pending.findIndex((r) => r.index === index);
  const edit = (index: number, change: (r: SqlResult) => SqlResult) => {
    const i = at(index);
    if (i < 0) return;
    pending = pending.map((r, j) => (j === i ? change(r) : r));
    soon();
  };
  const off = onQuery(queryId, (m) => {
    if (m.t === 'statement') { pending = [...pending, { index: m.index, start: m.start, end: m.end, columns: null, rows: [], command: null, rowCount: null, hasMore: false, closed: false, timeMs: null, error: null, ...(m.set ? { set: m.set } : {}) }]; soon(); }
    else if (m.t === 'columns') edit(m.index, (r) => ({ ...r, columns: m.columns }));
    // Rows are appended in place (no copy per chunk); the result object is new so the grid redraws. At most DB_UI_MAX_ROWS.
    else if (m.t === 'rows') edit(m.index, (r) => {
      const room = DB_UI_MAX_ROWS - r.rows.length;
      for (let k = 0; k < Math.min(room, m.rows.length); k++) r.rows.push(m.rows[k]);
      return { ...r, ...(m.rows.length >= room ? { capped: true } : {}) };
    });
    else if (m.t === 'statementEnd') edit(m.index, (r) => ({ ...r, command: m.command, rowCount: m.rowCount, hasMore: m.hasMore, truncated: m.truncated === true, timeMs: m.timeMs, loadingMore: false }));
    else if (m.t === 'statementError') {
      // Refused before it ran (read-only): no 'statement' message came, the split of the text says where it is.
      const span = at(m.index) < 0 ? splitSql(sql, dialectOf(ref.connectionId))[m.index] : undefined;
      if (at(m.index) < 0) pending = [...pending, { index: m.index, start: span?.start ?? 0, end: span?.end ?? 0, columns: null, rows: [], command: null, rowCount: null, hasMore: false, closed: true, timeMs: null, error: null }];
      edit(m.index, (r) => ({ ...r, error: m.error === 'cancelled' ? tr('Anulowano') : dbErrorMessage(m.error, m.server, ref.connectionId), readOnly: m.error === 'readOnly', stopped: m.error === 'cancelled', ...(m.server?.position ? { position: m.server.position } : {}), timeMs: m.timeMs, loadingMore: false }));
    } else if (m.t === 'resultClosed') edit(m.index, (r) => ({ ...r, closed: true, loadingMore: false }));
    else if (m.t === 'notice') patchTab<SqlTabState>(id, (t) => ({ notices: [...t.notices, m.message].slice(-500) }));
    else if (m.t === 'queryEnd') {
      if (timer) { clearTimeout(timer); flush(); }
      const results = pending;
      // The first result with rows, else the messages.
      const withRows = results.findIndex((r) => r.columns);
      patchTab<SqlTabState>(id, { running: false, timeMs: m.timeMs, cancelled: m.cancelled, results: [...results], shown: withRows >= 0 ? withRows : 'messages' });
      // Every statement that ran (further result sets of a CALL belong to their statement), with its own time and row count.
      recordHistory(ref.connectionId, results.filter((r) => !r.set && (r.command !== null || r.error !== null)).map((r) => ({
        sql: sql.slice(r.start, r.end), at: started, timeMs: r.timeMs ?? 0, rows: r.columns ? r.rows.length : r.rowCount, ok: !r.error, ...(r.error ? { error: r.error } : {}),
      })));
    }
  });
  queryListeners.set(id, off);
  const r = await window.mc.db.pg.query(sid, { queryId, sql, rowCap: DB_LIMITS.rowCap, ...(opts.readWrite ? { readWrite: true } : {}) });
  if (!r.ok) { off(); patchTab<SqlTabState>(id, { running: false, error: resultError(r, ref.connectionId) }); }
}

/** Rows one result keeps in this window; "Wczytaj więcej" stops there (with a note). */
export const DB_UI_MAX_ROWS = 200_000;

export async function loadMore(id: string, index: number): Promise<void> {
  const st = useDbTabs.getState()[id] as SqlTabState | undefined;
  const ref = docOf(id)?.db;
  if (!st?.sessionId || !st.queryId || st.running) return;
  if (st.results.find((r) => r.index === index)?.capped) return;
  patchTab<SqlTabState>(id, (t) => ({ results: t.results.map((r) => (r.index === index ? { ...r, loadingMore: true } : r)) }));
  const r = await window.mc.db.pg.fetchMore(st.sessionId, st.queryId, DB_LIMITS.rowCap);
  if (!r.ok) {
    patchTab<SqlTabState>(id, (t) => ({ results: t.results.map((x) => (x.index === index ? { ...x, loadingMore: false, hasMore: false, closed: true, ...(r.error === 'notFound' ? {} : { error: resultError(r, ref?.connectionId) }) } : x)) }));
  }
}

export async function cancelSql(id: string): Promise<void> {
  const st = useDbTabs.getState()[id] as SqlTabState | undefined;
  if (st?.sessionId && st.running) await window.mc.db.pg.cancel(st.sessionId);
}

/** "Save only after a commit" on or off; what is open stays open. */
export const setManual = (id: string, isManual: boolean): void => patchTab<SqlTabState>(id, { isManual });

/** COMMIT / ROLLBACK from the foot. */
export async function sqlTransaction(id: string, action: 'begin' | 'commit' | 'rollback'): Promise<void> {
  const ref = docOf(id)?.db;
  const sid = await sqlSession(id);
  if (!sid) return;
  const r = await window.mc.db.pg.transaction(sid, action);
  if (!r.ok) { patchTab<SqlTabState>(id, { error: resultError(r, ref?.connectionId) }); return; }
  patchTab<SqlTabState>(id, { error: null });
}

export const sqlTx = (id: string): DbTxStatus => {
  const st = useDbTabs.getState()[id] as SqlTabState | undefined;
  return (st?.sessionId && useDbStore.getState().sessions[st.sessionId]?.tx) || 'idle';
};

/** Open transactions of the SQL tabs (all, or of one connection): the quit, disconnect and delete questions. */
export function openTransactions(connectionId?: string): number {
  const tabs = useDbTabs.getState();
  return Object.keys(tabs).filter((id) => tabs[id].kind === 'sql' && sqlTx(id) !== 'idle' && (!connectionId || docOf(id)?.db?.connectionId === connectionId)).length;
}

/** Ends every session of a connection; SQL tabs with an open transaction are asked about first (they roll back). */
export async function disconnectAsking(connectionId: string, name: string): Promise<boolean> {
  const tx = openTransactions(connectionId);
  if (tx) {
    const choice = await askChoice(tr('Rozłączyć {name}?', { name }), tr('Otwarte transakcje: {count}. Zostaną wycofane (ROLLBACK).', { count: tx }), [
      { label: tr('Wycofaj i rozłącz'), value: 'go', danger: true },
    ]);
    if (choice !== 'go') return false;
  }
  disconnectConnection(connectionId);
  return true;
}

/** The fields of a connection its sessions were opened with (name, colour and group are not among them). */
const sessionFields = (c: DbConnection | DbConnectionInput): string =>
  JSON.stringify([c.host, c.port, c.user, c.database ?? null, c.dbIndex ?? null, c.tls, c.caPath ?? null, c.ssh ?? null, c.readOnly, c.statementTimeoutMs ?? null, c.path ?? null]);

/**
 * After a connection was changed: its live sessions still use the old settings (read-only, address, TLS, timeout). Asks to
 * reconnect them (open transactions roll back; tabs reconnect on their next action).
 */
export async function offerReconnect(before: DbConnection, after: DbConnectionInput): Promise<void> {
  if (sessionFields(before) === sessionFields(after)) return;
  const sessions = liveSessionsOf(before.id);
  if (!sessions) return;
  const tx = openTransactions(before.id);
  const body = [tr('Otwarte sesje tego połączenia ({count}) działają jeszcze z poprzednimi ustawieniami.', { count: sessions }),
    ...(tx ? [tr('Otwarte transakcje: {count}. Zostaną wycofane (ROLLBACK).', { count: tx })] : [])].join('\n');
  const choice = await askChoice(tr('Połączyć ponownie?'), body, [
    { label: tr('Połącz ponownie'), value: 'reconnect', primary: true, ...(tx ? { danger: true } : {}) },
    { label: tr('Później'), value: 'later' },
  ]);
  if (choice !== 'reconnect') return;
  const shared = Object.keys(useDbStore.getState().shared).filter((k) => k.startsWith(`${before.id}\n`)).map((k) => k.split('\n')[1]);
  disconnectConnection(before.id);
  // The tree comes back on the new settings.
  for (const database of shared) void ensureShared(before.id, database);
}

/** Table tabs of a connection with staged edits. */
export const stagedTabsOf = (connectionId: string): number =>
  useFileStore.getState().documents.filter((d) => d.db?.kind === 'table' && d.db.connectionId === connectionId && d.text).length;
export const stagedTabs = (): number => useFileStore.getState().documents.filter((d) => d.db?.kind === 'table' && d.text).length;

// ── closing ─────────────────────────────────────────────────────────────────

async function confirmClose(doc: FileDocument): Promise<boolean> {
  if (doc.redis) return confirmCloseRedis(doc);
  const ref = doc.db!;
  if (ref.kind === 'table') {
    const staged = stagedOf(doc.id);
    if (isStagedEmpty(staged)) return true;
    const choice = await askChoice(tr('Zapisać zmiany w tabeli {name}?', { name: ref.table }), tr('Zmiany czekające na zapis: {count}.', { count: stagedCount(staged) }), [
      { label: tr('Zapisz zmiany'), value: 'save', primary: true },
      { label: tr('Odrzuć zmiany'), value: 'discard', danger: true },
    ]);
    if (choice === 'save') return applyStaged(doc.id);
    return choice === 'discard';
  }
  if (ref.kind === 'sql') {
    if (sqlTx(doc.id) !== 'idle') {
      const choice = await askChoice(tr('Transakcja jest otwarta'), tr('Zamknięcie karty wycofa niezatwierdzone zmiany (ROLLBACK).'), [
        { label: tr('Wycofaj i zamknij'), value: 'rollback', danger: true },
      ]);
      if (choice !== 'rollback') return false;
      return true;
    }
    if (doc.text.trim() && doc.text !== doc.savedText && doc.text !== doc.diskText) {
      const choice = await askChoice(tr('Zamknąć skrypt SQL?'), tr('Tekst zapytania w karcie {name} zostanie utracony.', { name: doc.name }), [
        { label: tr('Zamknij bez zapisywania'), value: 'discard', danger: true },
      ]);
      return choice === 'discard';
    }
  }
  return true;
}

function closed(doc: FileDocument): void {
  reads.delete(doc.id);
  queryListeners.get(doc.id)?.();
  queryListeners.delete(doc.id);
  // The own session of a SQL tab ends with it (an open transaction rolls back on the server).
  if (doc.db?.kind === 'sql') releaseTab(doc.id);
  useDbTabs.setState((st) => { const next = { ...st }; delete next[doc.id]; return next; });
}

let hooked = false;
export function initDbTabs(): void {
  if (hooked) return;
  hooked = true;
  initDb();
  migrateOldHistory();
  setDbTabHooks({ confirmClose, closed });
  setDatabaseQuitWork({
    // 1.0.8: the detached windows' tabs count too (they report their work; see closeGuard detachedWork).
    pending: () => { const away = detachedWork(); return openTransactions() + away.tx > 0 || stagedTabs() + away.staged > 0 || redisDraftTotal() + away.redis > 0; },
    ask: confirmQuitDatabase,
    counts: () => databaseWork(),
    subscribe: (changed) => {
      useDbStore.subscribe((st, prev) => { if (st.sessions !== prev.sessions || st.tabSessions !== prev.tabSessions) changed(); });
      useFileStore.subscribe((st, prev) => { if (st.documents !== prev.documents) changed(); });
      useRedisDrafts.subscribe((st, prev) => { if (st.drafts !== prev.drafts) changed(); });
    },
  });
}

/**
 * Resolves true when quitting may go on: no SQL tab has an open transaction, no table tab has staged edits and no Redis tab has
 * unsaved values, or the user chose "Quit anyway" (transactions roll back; staged edits stay as drafts for the next start; Redis
 * values are lost).
 */
async function confirmQuitDatabase(quitLabel: string): Promise<boolean> {
  const away = detachedWork();
  const tx = openTransactions() + away.tx;
  const staged = stagedTabs() + away.staged;
  const redis = away.redis ? redisQuitText(redisDraftTotal() + away.redis) : redisQuitLine();
  if (!tx && !staged && !redis) return true;
  const lines = [
    ...(tx ? [tr('Otwarte transakcje: {count}. Zostaną wycofane (ROLLBACK).', { count: tx })] : []),
    ...(staged ? [tr('Tabele z niezapisanymi zmianami: {count}. Zmiany zostaną zachowane jako szkic.', { count: staged })] : []),
    ...(redis ? [redis] : []),
  ];
  const choice = await askChoice(tr('Zakończyć unimux z niezapisaną pracą w bazach danych?'), lines.join(' '), [
    { label: quitLabel, value: 'quit', danger: true },
  ]);
  return choice === 'quit';
}

/** This window's unsaved database work (a detached window reports it to the main window's quit question). */
export const databaseWork = (): { tx: number; staged: number; redis: number } => ({ tx: openTransactions(), staged: stagedTabs(), redis: redisDraftTotal() });

// ── moving a tab to another window (1.0.8) ──────────────────────────────────

/** What a database tab takes to another window: what it shows (rows, results) and its session. */
export interface DbTabHandoff { tab?: TabState; session: DbSessionHandoff }
/** Characters of a tab's state that travel at most; larger results stay behind (the tab loads or runs again there). */
const HANDOFF_STATE_MAX = 24 * 1024 * 1024;

/**
 * Whether the tab is in the middle of something that cannot move: a query that runs ('query': its rows arrive in this window),
 * or a page, a save or a DDL that loads ('busy': it ends in a moment).
 */
export function dbTabBusy(id: string): 'query' | 'busy' | null {
  const st = useDbTabs.getState()[id];
  if (!st) return null;
  if (st.kind === 'sql') return st.running ? 'query' : st.connecting ? 'busy' : null;
  if (st.kind === 'table') return st.loading || st.saving ? 'busy' : null;
  return st.loading ? 'busy' : null;
}

/** Waits (at most `ms`) until the tab is not busy; true when it is idle. */
export async function waitDbTabIdle(id: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (dbTabBusy(id) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
  return !dbTabBusy(id);
}

/**
 * A running query of a tab that should move: the user is asked to stop it first (its rows cannot follow the tab). True when
 * nothing runs (any more); false keeps the tab where it is.
 */
export async function settleQueryBeforeMove(id: string): Promise<boolean> {
  if (dbTabBusy(id) !== 'query') return true;
  const choice = await askChoice(tr('Zapytanie wciąż trwa'), tr('Kartę można przenieść, gdy zapytanie się skończy. Przerwać je teraz?'), [
    { label: tr('Przerwij i przenieś'), value: 'cancel', danger: true },
  ]);
  if (choice !== 'cancel') return false;
  await cancelSql(id);
  return waitDbTabIdle(id, 10_000);
}

/** The state a tab takes along (plain data; nothing in flight). */
export function exportDbTab(id: string): DbTabHandoff | null {
  const ref = docOf(id)?.db;
  if (!ref) return null;
  const st = useDbTabs.getState()[id];
  let tab: TabState | undefined = !st ? undefined
    : st.kind === 'sql' ? { ...st, running: false, connecting: false, results: st.results.map((r) => ({ ...r, loadingMore: false })) }
      : st.kind === 'table' ? { ...st, loading: false, saving: false } : { ...st, loading: false };
  try {
    if (tab && JSON.stringify(tab).length > HANDOFF_STATE_MAX) {
      // Too much to carry: a table loads its page again there, a SQL tab keeps its script and says why the results are gone.
      tab = tab.kind === 'table' ? { ...tab, rows: [], columns: [], info: null, sessionId: null }
        : tab.kind === 'sql' ? { ...tab, results: [], queryId: null, shown: 0, error: tr('Wyniki były zbyt duże, aby je przenieść. Uruchom zapytanie ponownie.') } : undefined;
    }
  } catch { tab = undefined; }
  return { ...(tab ? { tab } : {}), session: exportTabSession(id, ref.connectionId, ref.database, ref.kind) };
}

/** The tab went to another window: what it kept here goes, its own session is not ended (the other window uses it now). */
export function forgetMovedDbTab(id: string): void {
  queryListeners.get(id)?.();
  queryListeners.delete(id);
  forgetTabSession(id);
  useDbTabs.setState((st) => { if (!(id in st)) return st; const next = { ...st }; delete next[id]; return next; });
}

const TAB_KINDS = new Set(['table', 'sql', 'ddl']);
/**
 * A tab that comes from another window takes its state and sessions over, before its document arrives (its view must find them,
 * never load or log in again). `sessions`: main's sessions (db.sessions()).
 */
export function adoptDbTab(id: string, ref: DbTabRef, raw: unknown, sessions: readonly DbSessionState[]): void {
  if (!raw || typeof raw !== 'object') return;
  initDbTabs();
  const h = raw as Partial<DbTabHandoff>;
  const tab = h.tab && typeof h.tab === 'object' && TAB_KINDS.has(h.tab.kind) && h.tab.kind === ref.kind ? h.tab : undefined;
  if (tab) useDbTabs.setState((st) => ({ ...st, [id]: tab }));
  if (h.session && typeof h.session === 'object') adoptTabSession(id, h.session, sessions);
  // "Wczytaj więcej" of a result with an open cursor: its rows now come to this window.
  if (tab?.kind === 'sql' && tab.queryId && tab.results.some((r) => r.hasMore && !r.closed)) followMore(id, tab.queryId);
}

/** Rows of "Wczytaj więcej" of a moved SQL tab's last run (the run itself ended in the other window). */
function followMore(id: string, queryId: string): void {
  queryListeners.get(id)?.();
  const edit = (index: number, change: (r: SqlResult) => SqlResult) => patchTab<SqlTabState>(id, (t) => ({ results: t.results.map((r) => (r.index === index ? change(r) : r)) }));
  const off = onQuery(queryId, (m) => {
    if (m.t === 'rows') edit(m.index, (r) => {
      const room = Math.max(0, DB_UI_MAX_ROWS - r.rows.length);
      return { ...r, rows: [...r.rows, ...m.rows.slice(0, room)], ...(m.rows.length >= room ? { capped: true } : {}) };
    });
    else if (m.t === 'statementEnd') edit(m.index, (r) => ({ ...r, rowCount: m.rowCount, hasMore: m.hasMore, timeMs: m.timeMs, loadingMore: false }));
    else if (m.t === 'statementError') edit(m.index, (r) => ({ ...r, error: dbErrorMessage(m.error, m.server, docOf(id)?.db?.connectionId), loadingMore: false }));
    else if (m.t === 'resultClosed') edit(m.index, (r) => ({ ...r, closed: true, loadingMore: false }));
  });
  queryListeners.set(id, off);
}

/** A database tab of a detached window opened again after a restart (its view loads on a new session, asking as usual). */
export function reopenDbTab(ref: DbTabRef, name: string, relativePath: string): string {
  return openTab(ref, name, relativePath, '', true);
}
