// The "Bazy danych" rail panel (1.0.0): saved connections by group with their colour, type and state, and under a connected
// Postgres connection its databases, schemas, objects and, for tables and views, columns, keys and indexes (a MySQL / MariaDB
// connection: its databases, each holding its objects directly; a SQLite file: its objects right under it). Lists load lazily
// (dbTree says what an expanded node waits for) and the rows are windowed, so schemas with thousands of tables stay light.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { focusRedisKey, openRedisTab, viewLabel } from '../../redis/redisClient';
import { dbDefaultDatabase, dbEndpoint, dbKindLabel, isSqlKind, setDbGroupColor, type DbConnection, type DbKind } from '../../../../shared/db';
import { redisDataDisplay } from '../../../../shared/dbRedis';
import { PROJECT_COLORS } from '../../../../shared/state';
import { buildDbTree, nodeKey, toggleNode, type DbFolder, type DbPart, type DbTreeRow } from '../../../../shared/dbTree';
import { hasRows } from '../../../../shared/dbTabs';
import { quoteIdent } from '../../../../shared/dbSql';
import { rowWindow } from '../../../../shared/virtualRows';
import type { MessageKey } from '../../../../shared/i18n';
import { connectionState, ensureShared, initDb, isLive, loadMoreRedisKeys, refreshLoads, runLoad, sharedKey, useDbStore } from '../../db/dbClient';
import { disconnectAsking, initDbTabs, openDdlTab, openSqlTab, openTableTab, openTransactions, stagedTabsOf } from '../../db/tabs';
import { useI18n } from '../../i18n';
import { askChoice, setUi, toast, update, useStore } from '../../store';
import { openMenu, openMenuAt } from '../../ui/ContextMenu';
import type { MenuItem } from '../../ui/types';
import { Badge, Button, Callout, Icon, IconButton, SearchField, type IconName } from '../../ui';
import { EmptyLink, fillTokens, PanelEmpty } from '../PanelEmpty';
import { DbKindIcon } from './DbKindIcon';
import { DbLogin } from './DbLogin';
import './db.css';

const ROW = 24;
const FOLDER_LABEL: Record<DbFolder, MessageKey> = { tables: 'Tabele', views: 'Widoki', matviews: 'Widoki zmaterializowane', sequences: 'Sekwencje', functions: 'Funkcje', indexes: 'Indeksy', triggers: 'Wyzwalacze', events: 'Zdarzenia' };
/** A trigger: a lightning bolt, drawn like the other tree icons. */
const TriggerIcon = () => <svg className="db-trigger-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true"><path d="M9 1.5 3.5 9h4L6.5 14.5 12.5 7h-4z" /></svg>;
const OBJECT_ICON: Record<string, IconName> = { view: 'eye', matview: 'eye', sequence: 'sequence', function: 'function', procedure: 'function', event: 'clock' };
const PART_LABEL: Record<DbPart, MessageKey> = { columns: 'Kolumny', keys: 'Klucze', indexes: 'Indeksy' };
const formatCount = (n: number | null | undefined): string => (n === null || n === undefined || n < 0 ? '' : n >= 10000 ? `~${Math.round(n / 1000)}k` : `~${n}`);

export const openNewConnection = (kind: DbKind = 'postgres') => setUi({ modal: { kind: 'dbConnection', dbKind: kind } });
export const editConnection = (id: string) => setUi({ modal: { kind: 'dbConnection', connectionId: id } });

export async function deleteConnection(c: DbConnection, tr: (k: MessageKey, p?: Record<string, string | number>) => string): Promise<void> {
  const tx = openTransactions(c.id);
  const staged = stagedTabsOf(c.id);
  const body = [tr('Zapisane hasło też zostanie usunięte. Otwarte karty tego połączenia przestaną działać.'),
    ...(tx ? [tr('Otwarte transakcje: {count}. Zostaną wycofane (ROLLBACK).', { count: tx })] : []),
    ...(staged ? [tr('Tabele z niezapisanymi zmianami: {count}. Zmian nie będzie można zapisać.', { count: staged })] : [])].join('\n');
  const choice = await askChoice(tr('Usunąć połączenie {name}?', { name: c.name }), body, [
    { label: tr('Usuń połączenie'), value: 'delete', danger: true },
  ]);
  if (choice !== 'delete') return;
  const r = await window.mc.db.deleteConnection(c.id);
  if (!r.ok) toast(tr('Nie udało się zapisać zmian'), 'error');
}

export const DbPanel = memo(function DbPanel() {
  const { tr } = useI18n();
  useEffect(() => { initDb(); initDbTabs(); }, []);
  const connections = useStore((st) => st.s.dbConnections);
  const groupColors = useStore((st) => st.s.dbGroupColors);
  const sshHosts = useStore((st) => st.s.sshHosts);
  const sessions = useDbStore((st) => st.sessions);
  const shared = useDbStore((st) => st.shared);
  const tabSessions = useDbStore((st) => st.tabSessions);
  const prompts = useDbStore((st) => st.prompts);
  const loads = useDbStore((st) => st.loads);
  const openList = useDbStore((st) => st.open);
  const filter = useDbStore((st) => st.filter);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const open = useMemo(() => new Set(openList), [openList]);
  const live = (connectionId: string) => connectionState({ sessions }, connectionId) !== 'closed';
  const { rows, needed } = useMemo(() => buildDbTree({ connections, open, loads, filter, live }), [connections, open, loads, filter, sessions, shared]); // eslint-disable-line react-hooks/exhaustive-deps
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
  }, []);
  const win = rowWindow(view.top, view.height, ROW, rows.length, 12);

  const setOpen = (next: Set<string>) => useDbStore.setState({ open: [...next] });
  const connect = async (c: DbConnection) => {
    setErrors((e) => { const n = { ...e }; delete n[c.id]; return n; });
    const key = nodeKey.connection(c.id);
    if (!open.has(key)) setOpen(new Set([...open, key]));
    const r = await ensureShared(c.id);
    if (!r.ok) setErrors((e) => ({ ...e, [c.id]: r.error }));
  };
  const toggle = (row: DbTreeRow) => {
    if (row.type === 'connection') {
      if (!live(row.connection.id)) { void connect(row.connection); return; }
      setOpen(toggleNode(open, row));
      return;
    }
    if (row.type === 'database' && !row.current && !row.expanded && !sharedSessionLive(row.connectionId, row.database)) {
      // Another database of the server: its own session (prompts may appear above).
      void ensureShared(row.connectionId, row.database).then((r) => { if (!r.ok) setErrors((e) => ({ ...e, [row.connectionId]: r.error })); });
    }
    setOpen(toggleNode(open, row));
  };
  const sharedSessionLive = (connectionId: string, database: string) => isLive(sessions[shared[sharedKey(connectionId, database)]]);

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
      { id: 'edit', label: tr('Edytuj…'), onSelect: () => editConnection(c.id) },
      { id: 'duplicate', label: tr('Duplikuj'), onSelect: () => void window.mc.db.duplicateConnection(c.id) },
      { id: 'copy-address', label: tr('Kopiuj adres'), onSelect: () => window.mc.clipboardWrite(dbEndpoint(c)) },
      { separator: true },
      { id: 'remove', label: tr('Usuń połączenie'), danger: true, onSelect: () => void deleteConnection(c, tr) },
    ]);
  };
  const rowMenu = (row: DbTreeRow, x: number, y: number) => {
    if (row.type === 'connection') { connectionMenu(row.connection, x, y); return; }
    if (row.type === 'redisDb' || row.type === 'redisFolder' || row.type === 'redisKey') {
      const { connectionId, db } = row;
      openMenu(x, y, [
        { header: row.type === 'redisDb' ? `db${db}` : row.type === 'redisKey' ? redisDataDisplay(row.info.key) : row.path },
        ...(row.type === 'redisKey' ? [
          { id: 'open', label: tr('Otwórz'), onSelect: () => activate(row) },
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
  const onTreeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!rows.length) return;
    const at = Math.max(0, rows.findIndex((r) => r.key === selected));
    const row = rows[at];
    const go = (i: number) => {
      const index = Math.max(0, Math.min(rows.length - 1, i));
      setSelected(rows[index].key);
      const el = scroller.current;
      if (el) {
        const top = index * ROW;
        if (top < el.scrollTop) el.scrollTop = top;
        else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
      }
    };
    const expandable = 'expanded' in row && (row.type !== 'object' || row.expandable);
    switch (e.key) {
      case 'ArrowDown': go(selected ? at + 1 : 0); break;
      case 'ArrowUp': go(at - 1); break;
      case 'Home': go(0); break;
      case 'End': go(rows.length - 1); break;
      case 'PageDown': go(at + Math.max(1, Math.floor(view.height / ROW) - 1)); break;
      case 'PageUp': go(at - Math.max(1, Math.floor(view.height / ROW) - 1)); break;
      case 'ArrowRight':
        if (expandable && !row.expanded) toggle(row);
        else if (expandable) go(at + 1);
        break;
      case 'ArrowLeft': {
        if (expandable && row.expanded) { toggle(row); break; }
        for (let i = at - 1; i >= 0; i--) if (rows[i].depth < row.depth) { go(i); break; }
        break;
      }
      case 'Enter':
        if (row.type === 'object' || row.type === 'redisKey' || row.type === 'redisMore') activate(row);
        else if (expandable || (row.type === 'status' && row.retry)) activate(row);
        break;
      case 'ContextMenu': case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return;
        const el = scroller.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(row.key)}"]`);
        const b = el?.getBoundingClientRect();
        rowMenu(row, (b?.left ?? 0) + 24, (b?.top ?? 0) + ROW);
        break;
      }
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const activate = (row: DbTreeRow) => {
    if (row.type === 'object') {
      if (hasRows(row.object.kind)) openTableTab(row.connectionId, row.database, row.object.schema, row.object.name, row.object.kind);
      else openDdlTab(row.connectionId, row.database, row.object.schema, row.object.name, row.object.kind, row.object.args);
    } else if (row.type === 'redisKey') {
      // The key opens in the key browser of its DB (a tab of the strip), with its value.
      const tabId = openRedisTab(row.connectionId, 'keys', row.db);
      if (tabId) focusRedisKey(tabId, row.info.key);
    } else if (row.type === 'redisMore') void loadMoreRedisKeys(row.connectionId, row.db);
    else if (row.type === 'status' && row.retry) refreshLoads((k) => JSON.stringify(k) === row.retry);
    else if ('expanded' in row) toggle(row);
  };

  const hostLabel = (id: string) => sshHosts.find((h) => h.id === id)?.label ?? '?';
  // Redis sessions of tabs show their own login; the panel's (the tree's DBs) ask here.
  const panelSessions = new Set(Object.values(shared));
  // 1.0.8: only this window's sessions (a tab in its own window asks there).
  const ownSessions = new Set([...panelSessions, ...Object.values(tabSessions)]);
  const promptSessions = Object.values(sessions).filter((s) => !s.test && (s.kind !== 'redis' ? ownSessions.has(s.id) : panelSessions.has(s.id)) && prompts[s.id]);
  const connName = (id: string) => connections.find((c) => c.id === id)?.name ?? '?';

  const renderRow = (row: DbTreeRow, index: number) => {
    const style = { top: index * ROW, paddingLeft: 6 + row.depth * 14 } as CSSProperties;
    const expandable = 'expanded' in row && (row.type !== 'object' || row.expandable);
    const chevron = <span className={`db-chev ${expandable ? '' : 'none'} ${'expanded' in row && row.expanded ? 'open' : ''}`} aria-hidden="true">{expandable && <Icon name="chevron-down" size={12} />}</span>;
    let body: React.ReactNode = null;
    let title: string | undefined;
    switch (row.type) {
      case 'group': body = <><span className="db-group-icon" data-user-color={groupColors[row.name] ? '' : undefined} style={groupColors[row.name] ? { color: groupColors[row.name] } : undefined}><Icon name="folder" size={14} /></span><span data-testid="db-name" className="db-name">{row.name}</span><span className="db-meta">{row.count}</span></>; break;
      case 'connection': {
        const c = row.connection;
        const state = connectionState({ sessions }, c.id);
        title = `${c.name} (${dbKindLabel(c)})\n${c.user && c.kind !== 'sqlite' ? `${c.user}@` : ''}${dbEndpoint(c)}${c.ssh ? `\n${tr('przez SSH: {host}', { host: hostLabel(c.ssh.hostId) })}` : ''}${c.readOnly ? `\n${tr('Tylko do odczytu')}` : ''}`;
        body = <>
          <span title={dbKindLabel(c)}><DbKindIcon kind={c.kind} flavor={c.flavor} /></span>
          <span data-testid="db-name" className="db-name">{c.name}</span>
          {c.readOnly && <Badge tone="warning" title={tr('Tylko do odczytu')}>RO</Badge>}
          {c.ssh && <span className="db-meta">SSH</span>}
          <span className={`db-state ${state}`} aria-label={state === 'connected' ? tr('połączono') : state === 'connecting' ? tr('łączenie…') : tr('rozłączono')} />
        </>;
        break;
      }
      case 'database': body = <><Icon name="database" size={14} /><span data-testid="db-name" data-state={row.info.system ? 'dim' : undefined} className={`db-name ${row.info.system ? 'dim' : ''}`}>{row.database}</span>{row.current && <span className="db-meta">{tr('domyślna')}</span>}</>; break;
      case 'schema': body = <><Icon name="folder" size={14} /><span data-testid="db-name" data-state={row.schema.system ? 'dim' : undefined} className={`db-name ${row.schema.system ? 'dim' : ''}`}>{row.schema.name}</span></>; break;
      case 'folder': body = <><span className="db-folder-name">{tr(FOLDER_LABEL[row.folder])}</span><span className="db-meta">{row.count}</span></>; break;
      case 'object': {
        const o = row.object;
        const icon = o.kind === 'trigger' ? <TriggerIcon /> : o.kind === 'index' ? <span className="db-idx">ix</span> : <Icon name={OBJECT_ICON[o.kind] ?? 'table'} size={14} />;
        title = `${o.schema}.${o.name}${o.args !== undefined ? `(${o.args})` : ''}${o.returns ? ` → ${o.returns}` : ''}${o.detail ? `\n${o.detail}` : ''}${o.comment ? `\n${o.comment}` : ''}`;
        body = <>{icon}<span data-testid="db-name" className="db-name">{o.name}{o.args !== undefined ? <span className="db-args">({o.args})</span> : null}</span>{o.detail ? <span className="db-detail">{o.detail}</span> : <span className="db-meta">{formatCount(o.rowEstimate)}</span>}</>;
        break;
      }
      case 'part': body = <><span className="db-folder-name">{tr(PART_LABEL[row.part])}</span><span className="db-meta">{row.count}</span></>; break;
      case 'column': {
        const c = row.column;
        title = `${c.name} ${c.typeName}${c.nullable ? '' : ' NOT NULL'}${c.default !== null ? ` DEFAULT ${c.default}` : ''}${c.comment ? `\n${c.comment}` : ''}`;
        body = <>{row.primary ? <span data-testid="db-pk" className="db-pk"><Icon name="key" size={14} /></span> : <Icon name="column" size={14} />}<span data-testid="db-name" className="db-name">{c.name}</span><span data-testid="db-type" className="db-type">{c.typeName}{c.nullable ? '' : '!'}</span></>;
        break;
      }
      case 'constraint': title = row.constraint.definition; body = <><Icon name="key" size={14} /><span data-testid="db-name" className="db-name">{row.constraint.name}</span><span data-testid="db-type" className="db-type">{row.constraint.type === 'p' ? 'PK' : row.constraint.type === 'u' ? 'UNIQUE' : 'FK'}</span></>; break;
      case 'index': title = row.index.definition; body = <><span className="db-idx">ix</span><span data-testid="db-name" className="db-name">{row.index.name}</span><span data-testid="db-type" className="db-type">{row.index.unique ? 'UNIQUE' : ''}</span></>; break;
      case 'redisDb': body = <><Icon name="database" size={14} /><span data-testid="db-name" data-state={row.keys ? undefined : 'dim'} className={`db-name ${row.keys ? '' : 'dim'}`}>{`db${row.db}`}</span>{row.keys > 0 && <span className="db-meta">{formatCount(row.keys)}</span>}</>; break;
      case 'redisFolder': body = <><Icon name="folder" size={14} /><span data-testid="db-name" className="db-name">{row.name}</span><span className="db-meta">{row.count}</span></>; break;
      case 'redisKey': title = redisDataDisplay(row.info.key); body = <><Icon name="key" size={14} /><span data-testid="db-name" className="db-name">{row.name}</span></>; break;
      case 'redisMore': body = <span className="db-status db-more">{tr('Wczytaj więcej')}</span>; break;
      case 'status':
        body = row.status === 'loading' ? <span className="db-status">{tr('Wczytywanie…')}</span>
          : row.status === 'empty' ? <span className="db-status">{tr(row.keys ? 'Brak kluczy' : 'Brak obiektów')}</span>
            : <span className="db-status error" title={row.message}>{row.message} · {tr('Ponów')}</span>;
        break;
    }
    return (
      <div key={row.key} data-testid={row.type === 'connection' ? `db-connection-${row.connection.id}` : row.type === 'folder' ? `db-folder-${row.connectionId}.${row.database}.${row.schema}.${row.folder}` : `db-node-${row.type}`}
        className={`db-row db-${row.type} ${selected === row.key ? 'sel' : ''}`} style={style} title={title} data-key={row.key}
        role="treeitem" id={`db-tree-row-${index}`} aria-selected={selected === row.key} aria-expanded={'expanded' in row ? row.expanded : undefined} aria-level={row.depth + 1}
        onClick={() => { setSelected(row.key); if (row.type === 'connection' || row.type === 'group' || row.type === 'database' || row.type === 'schema' || row.type === 'folder' || row.type === 'part' || row.type === 'redisDb' || row.type === 'redisFolder' || row.type === 'redisMore' || (row.type === 'status' && row.retry)) activate(row); }}
        onDoubleClick={() => { if (row.type === 'object' || row.type === 'redisKey') activate(row); }}
        onContextMenu={(e) => { e.preventDefault(); setSelected(row.key); rowMenu(row, e.clientX, e.clientY); }}>
        {row.type === 'object' && row.expandable
          ? <span data-testid="db-chev-hit" className="db-chev-hit" onClick={(e) => { e.stopPropagation(); toggle(row); }}>{chevron}</span>
          : chevron}
        {body}
      </div>
    );
  };

  return (
    <div data-testid="db-panel" className="sidebar-content db-panel">
      {/* An empty panel has no head: its text starts under the title and offers both kinds itself. */}
      {connections.length > 0 && (
        <div className="db-panel-head">
          <SearchField data-testid="db-filter" placeholder={tr('Filtruj obiekty…')} aria-label={tr('Filtruj obiekty…')} value={filter} onChange={(v) => useDbStore.setState({ filter: v })} />
          <IconButton icon="plus" label={tr('Nowe połączenie')} testId="db-new-connection" data-action="new-connection"
            onClick={(e) => openMenuAt(e.currentTarget, [
              { header: tr('Nowe połączenie') },
              { id: 'postgres', label: 'PostgreSQL', onSelect: () => openNewConnection('postgres') },
              { id: 'mysql', label: 'MySQL / MariaDB', onSelect: () => openNewConnection('mysql') },
              { id: 'redis', label: 'Redis', onSelect: () => openNewConnection('redis') },
              { id: 'sqlite', label: 'SQLite', onSelect: () => openNewConnection('sqlite') },
            ])} />
        </div>
      )}
      {promptSessions.map((s) => (
        <div key={s.id} data-testid="db-panel-login" className="db-panel-login">
          <div className="db-panel-login-title">{connName(s.connectionId)}{s.database ? ` · ${s.database}` : ''}</div>
          <DbLogin sessionId={s.id} />
        </div>
      ))}
      {Object.entries(errors).filter(([id]) => connections.some((c) => c.id === id)).map(([id, message]) => (
        <Callout key={id} testId="db-panel-error" tone="danger" className="db-panel-error" onDismiss={() => setErrors((e) => { const n = { ...e }; delete n[id]; return n; })}>
          <strong>{connName(id)}</strong>: {message}
        </Callout>
      ))}
      {!connections.length ? (
        <PanelEmpty data-testid="db-empty" className="db-empty">
          <p>{fillTokens(tr('Dodaj połączenie z bazą {postgres}, {mysql}, {redis} lub otwórz plik {sqlite}.'), {
            postgres: <EmptyLink label={`${tr('Nowe połączenie')}: PostgreSQL`} onClick={() => openNewConnection('postgres')}>PostgreSQL</EmptyLink>,
            mysql: <EmptyLink label={`${tr('Nowe połączenie')}: MySQL / MariaDB`} onClick={() => openNewConnection('mysql')}>MySQL / MariaDB</EmptyLink>,
            redis: <EmptyLink label={`${tr('Nowe połączenie')}: Redis`} onClick={() => openNewConnection('redis')}>Redis</EmptyLink>,
            sqlite: <EmptyLink label={`${tr('Nowe połączenie')}: SQLite`} onClick={() => openNewConnection('sqlite')}>SQLite</EmptyLink>,
          })}</p>
          <Button testId="db-empty-new" className="db-empty-new" variant="primary" onClick={() => openNewConnection('postgres')}>{tr('Nowe połączenie')}</Button>
          <p>{tr('Bazy dostępne tylko na serwerze otworzysz przez tunel SSH.')}</p>
        </PanelEmpty>
      ) : (
        <div data-testid="db-tree" className="db-tree" ref={scroller} role="tree" tabIndex={0} aria-label={tr('Bazy danych')} onKeyDown={onTreeKey}
          aria-activedescendant={selected && rows.some((r) => r.key === selected) ? `db-tree-row-${rows.findIndex((r) => r.key === selected)}` : undefined}
          onMouseDown={(e) => { if ((e.target as HTMLElement).closest('.db-row')) scroller.current?.focus(); }} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
          <div style={{ height: rows.length * ROW, position: 'relative' }}>
            {rows.slice(win.start, win.end).map((row, i) => renderRow(row, win.start + i))}
          </div>
        </div>
      )}
    </div>
  );
});
