// The "Bazy danych" rail panel (1.0.0): saved connections by group and under a connected one what is in it: its tables at once
// (1.3.0), views and the rest in folders, and under a table its columns, keys and indexes. A click shows a table in the preview
// tab, a double click keeps its tab. Lists load lazily (dbTree says what an expanded node waits for) and the rows are windowed,
// so schemas with thousands of tables stay light.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { focusRedisKey, openRedisTab, viewLabel } from '../../redis/redisClient';
import { dbDefaultDatabase, dbEndpoint, dbKindLabel, isSqlKind, setDbGroupColor, type DbConnection, type DbSessionState } from '../../../../shared/db';
import { redisDataDisplay } from '../../../../shared/dbRedis';
import { PROJECT_COLORS } from '../../../../shared/state';
import { buildDbTree, nodeKey, toggleNode, type DbFolder, type DbPart, type DbTreeRow } from '../../../../shared/dbTree';
import { hasRows, type DbTabRef } from '../../../../shared/dbTabs';
import { quoteIdent } from '../../../../shared/dbSql';
import { variableRowWindow } from '../../../../shared/virtualRows';
import type { MessageKey } from '../../../../shared/i18n';
import type { OpenMode } from '../../../../shared/previewTabs';
import { editConnection, isNewFormShown, openNewConnection, useConnectionForms } from '../../db/connections';
import { connectionState, ensureShared, initDb, loadMoreRedisKeys, refreshLoads, runLoad, useDbStore } from '../../db/dbClient';
import { disconnectAsking, initDbTabs, openDdlTab, openSqlTab, openTableTab } from '../../db/tabs';
import { useFileStore } from '../../files';
import { useFrame } from '../../shell/rightPanelStore';
import { useI18n } from '../../i18n';
import { dropUntouchedForm } from '../../shell/formStore';
import { askChoice, getS, update, useStore } from '../../store';
import { ROW_H as ROW } from '../../theme/tokens';
import { openMenu } from '../../ui/ContextMenu';
import type { MenuItem } from '../../ui/types';
import { Icon, IconButton, SearchField, Spinner, type IconName } from '../../ui';
import { TreeRow } from '../../ui/TreeRow';
import { DbKindIcon } from './DbKindIcon';
import { DbLogin } from './DbLogin';
import { deleteConnection } from './deleteConnection';
import './db.css';

/** The space over a group. */
const GROUP_GAP = 8;
const FOLDERS: Record<DbFolder, { label: MessageKey; icon: IconName }> = {
  views: { label: 'Widoki', icon: 'eye' }, matviews: { label: 'Widoki zmaterializowane', icon: 'eye' }, sequences: { label: 'Sekwencje', icon: 'sequence' }, functions: { label: 'Funkcje', icon: 'function' },
  indexes: { label: 'Indeksy', icon: 'key' }, triggers: { label: 'Wyzwalacze', icon: 'bolt' }, events: { label: 'Zdarzenia', icon: 'clock' },
};
const OBJECT_ICON: Record<string, IconName> = { view: 'eye', matview: 'eye', sequence: 'sequence', function: 'function', procedure: 'function', event: 'clock', trigger: 'bolt', index: 'key' };
const PART_LABEL: Record<DbPart, MessageKey> = { columns: 'Kolumny', keys: 'Klucze', indexes: 'Indeksy' };
/** Rows whose click folds or opens them. */
const isFoldable = (row: DbTreeRow): boolean => 'expanded' in row && (row.type !== 'object' || row.expandable);

/** The key of the object that a tab shows. */
function shownObjectOf(ref: DbTabRef | undefined): string | null {
  if (ref?.kind === 'table') return nodeKey.object(ref.connectionId, ref.database, ref.schema, ref.table);
  return ref?.kind === 'ddl' ? nodeKey.object(ref.connectionId, ref.database, ref.schema, ref.name, ref.args) : null;
}

const toggled = (open: ReadonlySet<string>, key: string): Set<string> => { const next = new Set(open); if (!next.delete(key)) next.add(key); return next; };

export const DbPanel = memo(function DbPanel() {
  const { tr } = useI18n();
  useEffect(() => { initDb(); initDbTabs(); }, []);
  const all = useStore((st) => st.s.dbConnections);
  const trying = useConnectionForms((st) => st.trying);
  const connections = useMemo(() => (trying ? all.filter((c) => c.id !== trying) : all), [all, trying]);
  // Nothing to show yet: the work asks for the first connection, for as long as this panel is the chosen one.
  const isEmpty = !connections.length;
  useEffect(() => {
    if (!isEmpty) return;
    openNewConnection();
    return () => { if (!getS().dbConnections.some((c) => c.id !== useConnectionForms.getState().trying) && useStore.getState().ui.sidebarView !== 'db') dropUntouchedForm('dbConnection'); };
  }, [isEmpty]);
  const groupColors = useStore((st) => st.s.dbGroupColors);
  const sshHosts = useStore((st) => st.s.sshHosts);
  const sessions = useDbStore((st) => st.sessions);
  const shared = useDbStore((st) => st.shared);
  const tabSessions = useDbStore((st) => st.tabSessions);
  const prompts = useDbStore((st) => st.prompts);
  const loads = useDbStore((st) => st.loads);
  const openList = useDbStore((st) => st.open);
  const filter = useDbStore((st) => st.filter);
  const isFormShown = useFrame(isNewFormShown);
  const isWorkShown = useFrame(({ surface }) => surface === 'file' || surface === 'split');
  const front = useFileStore((st) => st.documents.find((d) => d.id === st.activeFileId));
  const shownObject = shownObjectOf(front?.db);
  /** Why a connection could not be opened; `of`: the values it was tried with (their `updatedAt`). */
  const [errors, setErrors] = useState<Record<string, { text: string; of: number }>>({});
  /** The row the keys act on; drawn only while the tree is used with them. */
  const [cursor, setCursor] = useState<string | null>(null);
  const [isByKey, setByKey] = useState(false);
  const open = useMemo(() => new Set(openList), [openList]);
  const live = (connectionId: string) => connectionState({ sessions }, connectionId) === 'connected';
  // Once it is open, from here or from a tab, its failure is a thing of the past.
  useEffect(() => { setErrors((now) => { const left = Object.entries(now).filter(([id]) => !live(id)); return left.length === Object.keys(now).length ? now : Object.fromEntries(left); }); }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps
  const failed = useMemo(() => Object.fromEntries(connections.flatMap((c) => (errors[c.id]?.of === c.updatedAt ? [[c.id, errors[c.id].text]] : []))), [connections, errors]);
  const { rows, needed } = useMemo(() => buildDbTree({ connections, open, loads, filter, live, failed }), [connections, open, loads, filter, sessions, shared, failed]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { for (const req of needed) void runLoad(req); }, [needed]);

  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 400 });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isEmpty]);
  const heightOf = (row: DbTreeRow, i: number): number => (row.type === 'group' && i > 0 ? ROW + GROUP_GAP : ROW);
  const win = variableRowWindow(view.top, view.height, rows.map(heightOf), 12);
  // The connections of a group stand at the edge like the others: its name over them says enough.
  const firstGroup = rows.findIndex((row) => row.type === 'group');

  const setOpen = (next: Set<string>) => useDbStore.setState({ open: [...next] });
  const connect = async (c: DbConnection) => {
    setErrors((e) => { const n = { ...e }; delete n[c.id]; return n; });
    const key = nodeKey.connection(c.id);
    if (!open.has(key)) setOpen(new Set([...open, key]));
    const r = await ensureShared(c.id);
    if (!r.ok) setErrors((e) => ({ ...e, [c.id]: { text: r.error, of: c.updatedAt } }));
  };
  const toggle = (row: DbTreeRow) => {
    if (row.type === 'connection' && !live(row.connection.id)) void connect(row.connection);
    else setOpen(toggleNode(open, row));
  };

  const connectionMenu = (c: DbConnection, x: number, y: number) => {
    const isOn = live(c.id);
    openMenu(x, y, [
      { header: c.name },
      ...(isSqlKind(c.kind) ? [
        isOn ? { id: 'disconnect', label: tr('Rozłącz'), onSelect: () => void disconnectAsking(c.id, c.name) } : { id: 'connect', label: tr('Połącz'), onSelect: () => void connect(c) },
        { id: 'new-sql', label: tr('Nowy edytor SQL'), onSelect: () => openSqlTab(c.id, dbDefaultDatabase(c)) },
        ...(isOn ? [{ id: 'refresh', label: tr('Odśwież'), onSelect: () => refreshLoads((k) => k[1] === c.id) }] : []),
        { separator: true } as MenuItem,
      ] : []),
      ...(c.kind === 'redis' ? [
        // Disconnecting ends the sessions of its tabs (they offer to connect again).
        isOn ? { id: 'disconnect', label: tr('Rozłącz'), onSelect: () => void disconnectAsking(c.id, c.name) } : { id: 'connect', label: tr('Połącz'), onSelect: () => void connect(c) },
        ...(isOn ? [{ id: 'refresh', label: tr('Odśwież'), onSelect: () => refreshLoads((k) => k[1] === c.id) }] : []),
        ...(['keys', 'console', 'pubsub', 'info'] as const).map((view) => ({ id: `redis-${view}`, label: view === 'keys' ? tr('Otwórz przeglądarkę kluczy') : viewLabel(view), onSelect: () => { openRedisTab(c.id, view); } })),
        { separator: true } as MenuItem,
      ] : []),
      ...(isOn && isSqlKind(c.kind) && c.kind !== 'sqlite'
        ? [{ id: 'system', label: tr('Pokaż schematy systemowe'), checked: open.has(nodeKey.system(c.id)), onSelect: () => setOpen(toggled(open, nodeKey.system(c.id))) }] : []),
      { id: 'edit', label: tr('Edytuj…'), onSelect: () => void editConnection(c.id) },
      { id: 'duplicate', label: tr('Duplikuj'), onSelect: () => void window.mc.db.duplicateConnection(c.id) },
      { id: 'copy-address', label: tr('Kopiuj adres'), onSelect: () => window.mc.clipboardWrite(dbEndpoint(c)) },
      { separator: true },
      { id: 'remove', label: tr('Usuń połączenie'), danger: true, onSelect: () => void deleteConnection(c) },
    ]);
  };
  /** What stands in a row that tells of a failure, in full; the reason is said where a pointer is not needed too. */
  const failureOf = (row: Extract<DbTreeRow, { type: 'status' }>): { what: string; why: string } => {
    const connection = connections.find((c) => nodeKey.connection(c.id) === row.retry);
    return { what: connection ? tr('Nie udało się połączyć z {name}', { name: connection.name }) : tr('Nie udało się wczytać'), why: row.message ?? '' };
  };
  const showFailure = async (row: Extract<DbTreeRow, { type: 'status' }>) => {
    const { what, why } = failureOf(row);
    if (await askChoice(what, why, [{ label: tr('Spróbuj ponownie'), value: 'retry', primary: true }], { cancelLabel: tr('Zamknij') }) === 'retry') activate(row, 'preview');
  };
  const rowMenu = (row: DbTreeRow, x: number, y: number) => {
    if (row.type === 'status') {
      if (row.status === 'error') openMenu(x, y, [{ id: 'retry', label: tr('Spróbuj ponownie'), onSelect: () => activate(row, 'preview') }, { id: 'details', label: tr('Szczegóły'), onSelect: () => void showFailure(row) }]);
      return;
    }
    if (row.type === 'connection') { connectionMenu(row.connection, x, y); return; }
    if (row.type === 'redisDb' || row.type === 'redisFolder' || row.type === 'redisKey') {
      const { connectionId, db } = row;
      openMenu(x, y, [
        { header: row.type === 'redisDb' ? `db${db}` : row.type === 'redisKey' ? redisDataDisplay(row.info.key) : row.path },
        ...(row.type === 'redisKey' ? [
          { id: 'open', label: tr('Otwórz'), onSelect: () => activate(row, 'keep') },
          { id: 'copy-name', label: tr('Kopiuj nazwę klucza'), onSelect: () => window.mc.clipboardWrite(redisDataDisplay(row.info.key)) },
        ] : [{ id: 'open-keys', label: tr('Otwórz przeglądarkę kluczy'), onSelect: () => { openRedisTab(connectionId, 'keys', db); } }]),
        { id: 'refresh', label: tr('Odśwież'), onSelect: () => refreshLoads((k) => k[0] === 'redisKeys' && k[1] === connectionId && k[2] === String(db)) },
      ]);
      return;
    }
    if (row.type === 'group') {
      // The colour belongs to the folder: its connections show it in their rows and tabs.
      openMenu(x, y, [
        { header: row.name },
        { colors: PROJECT_COLORS, onPick: (color) => update((st) => setDbGroupColor(st, row.name, color)) },
        ...(groupColors[row.name] ? [{ id: 'color-clear', label: tr('Usuń kolor'), onSelect: () => update((st) => setDbGroupColor(st, row.name, undefined)) }] : []),
      ]);
      return;
    }
    const items: MenuItem[] = [];
    const kind = 'connectionId' in row ? connections.find((c) => c.id === row.connectionId)?.kind : undefined;
    const mysql = kind === 'mysql';
    const sqlite = kind === 'sqlite';
    const dialect = mysql ? 'mysql' : sqlite ? 'sqlite' : 'postgres';
    if (row.type === 'database') {
      items.push({ header: row.database }, { id: 'new-sql', label: tr('Nowy edytor SQL tutaj'), onSelect: () => openSqlTab(row.connectionId, row.database) },
        { id: 'copy-name', label: tr('Kopiuj nazwę'), onSelect: () => window.mc.clipboardWrite(row.database) },
        { id: 'refresh', label: tr('Odśwież'), onSelect: () => refreshLoads((k) => k[1] === row.connectionId && k[2] === row.database) });
    } else if (row.type === 'schema' || row.type === 'folder') {
      const schema = row.type === 'schema' ? row.schema.name : row.schema;
      // A MySQL database is the schema: its SQL editor opens on it (USE is what its session starts with).
      items.push({ header: schema }, { id: 'new-sql', label: tr('Nowy edytor SQL tutaj'), onSelect: () => (mysql ? openSqlTab(row.connectionId, schema) : sqlite ? openSqlTab(row.connectionId, row.database) : openSqlTab(row.connectionId, row.database, `SET search_path TO ${quoteIdent(schema)};\n\n`)) },
        { id: 'copy-name', label: tr('Kopiuj nazwę'), onSelect: () => window.mc.clipboardWrite(schema) },
        { id: 'refresh', label: tr('Odśwież'), onSelect: () => refreshLoads((k) => k[1] === row.connectionId && k[2] === row.database && k[3] === schema) });
    } else if (row.type === 'object') {
      const o = row.object;
      // A SQLite file shows its main database only: the name alone is the full name.
      const qualified = sqlite ? quoteIdent(o.name, dialect) : `${quoteIdent(o.schema, dialect)}.${quoteIdent(o.name, dialect)}`;
      items.push({ header: sqlite ? o.name : `${o.schema}.${o.name}` });
      if (hasRows(o.kind)) items.push({ id: 'open-data', label: tr('Otwórz dane'), onSelect: () => openTableTab(row.connectionId, row.database, o.schema, o.name, o.kind) });
      items.push({ id: 'new-sql', label: tr('Nowy edytor SQL tutaj'), onSelect: () => openSqlTab(row.connectionId, mysql ? o.schema : row.database, hasRows(o.kind) ? `SELECT * FROM ${qualified} LIMIT 100;\n` : '') });
      items.push({ id: 'copy-name', label: tr('Kopiuj nazwę'), onSelect: () => window.mc.clipboardWrite(o.name) });
      items.push({ id: 'copy-full-name', label: tr('Kopiuj pełną nazwę'), onSelect: () => window.mc.clipboardWrite(qualified) });
      items.push({ id: 'show-ddl', label: tr('Pokaż DDL'), onSelect: () => openDdlTab(row.connectionId, row.database, o.schema, o.name, o.kind, o.args) });
      items.push({ separator: true }, { id: 'refresh', label: tr('Odśwież'), onSelect: () => refreshLoads((k) => k[1] === row.connectionId && k[2] === row.database && k[3] === o.schema && (k[0] === 'objects' || k[4] === o.name)) });
    } else if (row.type === 'column') {
      items.push({ header: row.column.name }, { id: 'copy-name', label: tr('Kopiuj nazwę'), onSelect: () => window.mc.clipboardWrite(row.column.name) });
    } else if (row.type === 'constraint' || row.type === 'index') {
      const name = row.type === 'constraint' ? row.constraint.name : row.index.name;
      const def = row.type === 'constraint' ? row.constraint.definition : row.index.definition;
      items.push({ header: name }, { id: 'copy-name', label: tr('Kopiuj nazwę'), onSelect: () => window.mc.clipboardWrite(name) }, { id: 'copy-definition', label: tr('Kopiuj definicję'), onSelect: () => window.mc.clipboardWrite(def) });
    } else return;
    openMenu(x, y, items);
  };
  /** Keyboard of the tree (like the Files tree): arrows move and fold, Enter opens, the menu key or Shift+F10 opens the menu. */
  const onTreeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!rows.length || e.target !== e.currentTarget) return;
    const found = rows.findIndex((r) => r.key === cursor);
    const at = Math.max(0, found < 0 ? rows.findIndex((r) => r.key === shownObject) : found);
    const row = rows[at];
    const go = (i: number) => {
      const index = Math.max(0, Math.min(rows.length - 1, i));
      setCursor(rows[index].key);
      const el = scroller.current;
      if (!el) return;
      const top = rows.slice(0, index).reduce((sum, r, n) => sum + heightOf(r, n), 0);
      const bottom = top + heightOf(rows[index], index);
      if (top < el.scrollTop) el.scrollTop = top;
      else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    };
    const isOpenRow = 'expanded' in row && row.expanded;
    const expandable = isFoldable(row);
    switch (e.key) {
      case 'ArrowDown': go(cursor ? at + 1 : at); break;
      case 'ArrowUp': go(at - 1); break;
      case 'Home': go(0); break;
      case 'End': go(rows.length - 1); break;
      case 'PageDown': go(at + Math.max(1, Math.floor(view.height / ROW) - 1)); break;
      case 'PageUp': go(at - Math.max(1, Math.floor(view.height / ROW) - 1)); break;
      case 'ArrowRight':
        if (expandable && !isOpenRow) toggle(row);
        else if (expandable) go(at + 1);
        break;
      case 'ArrowLeft': {
        if (isOpenRow) { toggle(row); break; }
        for (let i = at - 1; i >= 0; i--) if (rows[i].depth < row.depth) { go(i); break; }
        break;
      }
      case 'Enter': activate(row, 'keep'); break;
      case ' ': activate(row, 'preview'); break;
      case 'ContextMenu': case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return;
        const el = scroller.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(row.key)}"]`);
        const b = el?.getBoundingClientRect();
        rowMenu(row, (b?.left ?? 0) + 24, (b?.top ?? 0) + ROW);
        break;
      }
      default: return;
    }
    setByKey(true);
    e.preventDefault();
    e.stopPropagation();
  };

  const activate = (row: DbTreeRow, mode: OpenMode) => {
    if (row.type === 'object') {
      if (hasRows(row.object.kind)) openTableTab(row.connectionId, row.database, row.object.schema, row.object.name, row.object.kind, mode);
      else openDdlTab(row.connectionId, row.database, row.object.schema, row.object.name, row.object.kind, row.object.args, mode);
    } else if (row.type === 'redisKey') {
      // The key opens in the key browser of its DB (a tab of the strip), with its value.
      const tabId = openRedisTab(row.connectionId, 'keys', row.db);
      if (tabId) focusRedisKey(tabId, row.info.key);
    } else if (row.type === 'redisMore') void loadMoreRedisKeys(row.connectionId, row.db);
    else if (row.type === 'status') {
      const failed = connections.find((c) => nodeKey.connection(c.id) === row.retry);
      if (failed) void connect(failed);
      else if (row.retry) refreshLoads((k) => JSON.stringify(k) === row.retry);
    }
    else if ('expanded' in row) toggle(row);
  };

  const hostLabel = (id: string) => sshHosts.find((h) => h.id === id)?.label ?? '?';
  // Redis sessions of tabs show their own login; the panel's (the tree's DBs) ask here.
  const panelSessions = new Set(Object.values(shared));
  // 1.0.8: only this window's sessions (a tab in its own window asks there), and not the ones the tab in front asks about.
  const ownSessions = new Set([...panelSessions, ...Object.values(tabSessions)]);
  const isAskedInFront = (s: DbSessionState): boolean => isWorkShown && (front?.db?.kind === 'table' ? s.connectionId === front.db.connectionId : front?.db?.kind === 'sql' && tabSessions[front.id] === s.id);
  const promptSessions = Object.values(sessions).filter((s) => !s.test && (s.kind !== 'redis' ? ownSessions.has(s.id) : panelSessions.has(s.id)) && prompts[s.id] && !(isFormShown && s.connectionId === trying) && !isAskedInFront(s));
  const connName = (id: string) => all.find((c) => c.id === id)?.name ?? '?';

  const parts = (row: DbTreeRow): { name: ReactNode; icon?: ReactNode; remark?: ReactNode; state?: ReactNode; actions?: ReactNode; title?: string; isSoft?: boolean; isDim?: boolean } => {
    switch (row.type) {
      case 'group': return { name: row.name, icon: groupColors[row.name] && <i className="db-group-color" data-user-color="" style={{ background: groupColors[row.name] }} /> };
      case 'connection': {
        const c = row.connection;
        const state = connectionState({ sessions }, c.id);
        return {
          name: c.name, icon: <DbKindIcon kind={c.kind} flavor={c.flavor} />,
          title: [`${c.name} (${dbKindLabel(c)})`, `${c.user && c.kind !== 'sqlite' ? `${c.user}@` : ''}${dbEndpoint(c)}`, c.ssh && tr('przez SSH: {host}', { host: hostLabel(c.ssh.hostId) })].filter(Boolean).join('\n'),
          state: <>
            {c.readOnly && <Icon name="lock" size={14} title={tr('Tylko do odczytu')} />}
            {state === 'connecting' ? <Spinner size={12} label={tr('łączenie…')} /> : state === 'connected' && <span className="db-live" role="img" aria-label={tr('połączono')} />}
          </>,
          actions: <IconButton icon="edit" size="sm" label={`${tr('Edytuj')}: ${c.name}`} testId={`db-edit-${c.id}`} tabIndex={-1} onClick={() => void editConnection(c.id)} />,
        };
      }
      case 'database': return { name: row.database, icon: <Icon name="database" size={14} />, isDim: row.info.system };
      case 'schema': return { name: row.schema.name, icon: <Icon name="folder" size={14} />, isDim: row.schema.system };
      case 'folder': return { name: tr(FOLDERS[row.folder].label), icon: <Icon name={FOLDERS[row.folder].icon} size={14} />, state: row.count, isSoft: true };
      case 'object': {
        const o = row.object;
        return {
          name: o.args === undefined ? o.name : `${o.name}(${o.args})`, icon: <Icon name={OBJECT_ICON[o.kind] ?? 'table'} size={14} />, remark: o.detail || undefined,
          title: `${o.schema}.${o.name}${o.args !== undefined ? `(${o.args})` : ''}${o.returns ? ` → ${o.returns}` : ''}${o.detail ? `\n${o.detail}` : ''}${o.comment ? `\n${o.comment}` : ''}`,
        };
      }
      case 'part': return { name: tr(PART_LABEL[row.part]), state: row.count, isSoft: true };
      case 'column': {
        const c = row.column;
        return {
          name: c.name, icon: row.primary && <span data-testid="db-pk"><Icon name="key" size={14} title={tr('Klucz główny')} /></span>, remark: <span data-testid="db-type">{c.typeName}</span>,
          title: `${c.name} ${c.typeName}${c.nullable ? '' : ' NOT NULL'}${c.default !== null ? ` DEFAULT ${c.default}` : ''}${c.comment ? `\n${c.comment}` : ''}`,
        };
      }
      case 'constraint': return { name: row.constraint.name, title: row.constraint.definition, remark: <span data-testid="db-type">{row.constraint.type === 'p' ? 'PK' : row.constraint.type === 'u' ? 'UNIQUE' : 'FK'}</span> };
      case 'index': return { name: row.index.name, title: row.index.definition, remark: row.index.unique ? <span data-testid="db-type">UNIQUE</span> : undefined };
      case 'redisDb': return { name: `db${row.db}`, icon: <Icon name="database" size={14} />, state: row.keys || undefined, isDim: !row.keys };
      case 'redisFolder': return { name: row.name, icon: <Icon name="folder" size={14} />, state: row.count };
      case 'redisKey': return { name: row.name, icon: <Icon name="key" size={14} />, title: redisDataDisplay(row.info.key) };
      case 'redisMore': return { name: tr('Wczytaj więcej'), isSoft: true };
      case 'status': return {
        name: row.status === 'loading' ? tr('Wczytywanie…') : row.status === 'empty' ? tr(row.unmatched ? 'Nic nie pasuje' : row.keys ? 'Brak kluczy' : 'Brak obiektów')
          : <>{tr(rows.some((r) => r.type === 'connection' && r.key === row.retry) ? 'Nie udało się połączyć' : 'Nie udało się wczytać')} · <span className="db-retry">{tr('Ponów')}</span></>,
        title: row.message, isSoft: true,
      };
    }
  };

  const renderRow = (row: DbTreeRow, index: number) => {
    const { title, isSoft, isDim, name, ...look } = parts(row);
    const opens = row.type === 'object' || row.type === 'redisKey';
    const failure = row.type === 'status' && row.status === 'error' ? failureOf(row) : null;
    return (
      <TreeRow
        key={row.key} id={`db-tree-row-${index}`} data-key={row.key}
        testId={row.type === 'connection' ? `db-connection-${row.connection.id}` : row.type === 'folder' ? `db-folder-${row.connectionId}.${row.database}.${row.schema}.${row.folder}` : `db-node-${row.type}`}
        className={`db-${row.type} ${isSoft ? 'is-soft' : ''}`}
        {...look}
        name={<span data-testid="db-name" data-state={row.type === 'status' ? row.status : isDim ? 'dim' : undefined} title={title}>{name}</span>}
        depth={firstGroup >= 0 && index > firstGroup ? row.depth - 1 : row.depth} aria-level={row.depth + 1}
        aria-label={failure ? `${failure.what}. ${failure.why}. ${tr('Ponów')}` : undefined}
        open={isFoldable(row) ? 'expanded' in row && row.expanded : undefined}
        onToggle={opens ? () => toggle(row) : undefined} toggleTestId="db-chev-hit"
        selected={row.key === shownObject} focused={isByKey && row.key === cursor} dimmed={isDim}
        onClick={(e) => { setCursor(row.key); if (opens || e.detail < 2) activate(row, 'preview'); }}
        onDoubleClick={() => { if (opens) activate(row, 'keep'); }}
        onContextMenu={(e) => { e.preventDefault(); setCursor(row.key); rowMenu(row, e.clientX, e.clientY); }}
      />
    );
  };

  const cursorAt = rows.findIndex((r) => r.key === cursor);
  // Read out once, when it comes: the row itself is only read when the keys reach it.
  const news = useMemo(() => rows.flatMap((r) => { if (r.type !== 'status' || r.status !== 'error') return []; const { what, why } = failureOf(r); return [`${what}. ${why}`]; }), [rows, tr]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div data-testid="db-panel" className="sidebar-content db-panel">
      <div className="sr-only" role="status" data-testid="db-tree-news">{news.map((text) => <p key={text}>{text}</p>)}</div>
      {!isEmpty && (
        <div className="db-panel-search">
          <SearchField data-testid="db-filter" placeholder={tr('Szukaj')} aria-label={tr('Szukaj')} value={filter} onChange={(v) => useDbStore.setState({ filter: v })} />
        </div>
      )}
      {promptSessions.map((s) => (
        <div key={s.id} data-testid="db-panel-login" className="db-panel-login">
          <div className="db-panel-login-title">{connName(s.connectionId)}{s.database ? ` · ${s.database}` : ''}</div>
          <DbLogin sessionId={s.id} />
        </div>
      ))}
      {!isEmpty && (
        <div data-testid="db-tree" className="db-tree" ref={scroller} role="tree" tabIndex={0} aria-label={tr('Bazy danych')} onKeyDown={onTreeKey}
          aria-activedescendant={cursorAt >= 0 ? `db-tree-row-${cursorAt}` : undefined}
          onFocus={(e) => { if (e.target === e.currentTarget && e.currentTarget.matches(':focus-visible')) { setByKey(true); setCursor((now) => now ?? shownObject ?? rows[0]?.key ?? null); } }}
          onMouseDown={() => setByKey(false)} onBlur={() => setByKey(false)}
          onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
          <div style={{ paddingTop: win.padTop, paddingBottom: win.padBottom }}>
            {rows.slice(win.start, win.end).map((row, i) => renderRow(row, win.start + i))}
          </div>
        </div>
      )}
    </div>
  );
});
