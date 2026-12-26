// The tree of the "Bazy danych" panel (1.0.0) as a flat list of rows: connection groups, connections, databases, schemas,
// tables, folders of the other objects and, under a table or view, its columns, keys and indexes; for Redis its DBs, whose keys
// are in the work (1.3.0). A level with one thing in it is not drawn (1.3.0): the tables of a server with one
// database and one schema stand right under the connection. Pure: the panel keeps what is expanded and what was loaded; this
// file turns that into rows (virtualized by the panel) and says what still has to be loaded.
import { dbDefaultDatabase, isSqlKind, type DbColumnInfo, type DbConnection, type DbConstraintInfo, type DbDatabaseInfo, type DbIndexInfo, type DbObjectInfo, type DbObjectKind, type DbSchemaInfo, type DbTableInfo } from './db';
import type { RedisDbList } from './dbRedis';

export type DbLoad<T = unknown> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'error'; message: string };

/** Keys of loaded lists (one request each). */
export const loadKey = {
  databases: (c: string) => JSON.stringify(['databases', c]),
  schemas: (c: string, db: string) => JSON.stringify(['schemas', c, db]),
  objects: (c: string, db: string, schema: string) => JSON.stringify(['objects', c, db, schema]),
  info: (c: string, db: string, schema: string, name: string) => JSON.stringify(['info', c, db, schema, name]),
  redisDbs: (c: string) => JSON.stringify(['redisDbs', c]),
};
/** DBs a Redis server shows when CONFIG GET databases is not allowed (the default of redis.conf), and at most. */
export const REDIS_DEFAULT_DBS = 16;
const REDIS_MAX_DBS = 256;
/** A filter reads the folded schemas of a database for their names, one request each: with more of them only those read before. */
export const SEARCHED_SCHEMAS = 50;
export type DbLoadRequest =
  | { kind: 'databases'; key: string; connectionId: string }
  | { kind: 'schemas'; key: string; connectionId: string; database: string }
  | { kind: 'objects'; key: string; connectionId: string; database: string; schema: string }
  | { kind: 'info'; key: string; connectionId: string; database: string; schema: string; name: string }
  | { kind: 'redisDbs'; key: string; connectionId: string };

/** Keys of tree nodes (what is expanded). */
export const nodeKey = {
  group: (name: string) => JSON.stringify(['g', name]),
  connection: (c: string) => JSON.stringify(['c', c]),
  /** Kept among the open nodes: the schemas and databases of the server itself show too; for Redis its empty DBs. */
  system: (c: string) => JSON.stringify(['sys', c]),
  database: (c: string, db: string) => JSON.stringify(['d', c, db]),
  schema: (c: string, db: string, s: string) => JSON.stringify(['s', c, db, s]),
  folder: (c: string, db: string, s: string, folder: DbFolder) => JSON.stringify(['f', c, db, s, folder]),
  object: (c: string, db: string, s: string, name: string, args = '') => JSON.stringify(['o', c, db, s, name, args]),
  part: (c: string, db: string, s: string, name: string, part: DbPart) => JSON.stringify(['p', c, db, s, name, part]),
  redisDb: (c: string, db: number) => JSON.stringify(['rd', c, db]),
};

export type DbFolder = 'views' | 'matviews' | 'sequences' | 'functions' | 'indexes' | 'triggers' | 'events';
export type DbPart = 'columns' | 'keys' | 'indexes';
/** The objects without a folder: they stand right in their schema. */
const TABLE_KINDS: readonly DbObjectKind[] = ['table', 'partitioned', 'foreign'];
export const FOLDER_KINDS: Record<DbFolder, readonly DbObjectKind[]> = {
  views: ['view'], matviews: ['matview'], sequences: ['sequence'], functions: ['function', 'procedure'],
  // 1.0.6: SQLite's indexes, the triggers of SQLite and MySQL / MariaDB, MySQL's scheduled events.
  indexes: ['index'], triggers: ['trigger'], events: ['event'],
};
const FOLDERS = Object.keys(FOLDER_KINDS) as DbFolder[];
/** Objects with columns (expandable in the tree). */
export const hasColumns = (kind: DbObjectKind): boolean => kind === 'table' || kind === 'partitioned' || kind === 'foreign' || kind === 'view' || kind === 'matview';

interface Ctx { connectionId: string; database: string }
/** `auto`: the node starts open (folding it is what gets remembered). */
export type DbTreeRow = { key: string; depth: number; auto?: boolean } & (
  | { type: 'group'; name: string; expanded: boolean; count: number }
  | { type: 'connection'; connection: DbConnection; expanded: boolean }
  | ({ type: 'database'; info: DbDatabaseInfo; current: boolean; expanded: boolean } & Ctx)
  | ({ type: 'schema'; schema: DbSchemaInfo; expanded: boolean } & Ctx)
  | ({ type: 'folder'; schema: string; folder: DbFolder; count: number; expanded: boolean } & Ctx)
  | ({ type: 'object'; object: DbObjectInfo; expanded: boolean; expandable: boolean } & Ctx)
  | ({ type: 'part'; schema: string; name: string; part: DbPart; count: number; expanded: boolean } & Ctx)
  | { type: 'column'; column: DbColumnInfo; primary: boolean }
  | { type: 'constraint'; constraint: DbConstraintInfo }
  | { type: 'index'; index: DbIndexInfo }
  /** `unmatched`: the filter leaves nothing of the whole tree. */
  | { type: 'status'; status: 'loading' | 'error' | 'empty'; message?: string; retry?: string; unmatched?: true }
  | { type: 'redisDb'; connectionId: string; db: number; /** null: the server does not say. */ keys: number | null }
);

export interface DbTreeInput {
  connections: readonly DbConnection[];
  open: ReadonlySet<string>;
  loads: Readonly<Record<string, DbLoad>>;
  /**
   * Looks at every name of the tree, also in what is folded: one that matches keeps what is in it, one without a match inside
   * goes away. Only another database stays closed, reading it takes a connection of its own.
   */
  filter: string;
  /** Whether a connection's tree may show children (it has a live session). */
  live: (connectionId: string) => boolean;
  /** Why a connection could not be opened, by its id: said in a row under it that tries again. */
  failed?: Readonly<Record<string, string>>;
}

const sortedGroups = (connections: readonly DbConnection[]): Array<{ group: string | null; items: DbConnection[] }> => {
  const groups = new Map<string | null, DbConnection[]>();
  for (const c of connections) groups.set(c.group ?? null, [...(groups.get(c.group ?? null) ?? []), c]);
  const names = [...groups.keys()].filter((g): g is string => g !== null).sort((a, b) => a.localeCompare(b));
  return [...(groups.has(null) ? [{ group: null, items: groups.get(null)! }] : []), ...names.map((g) => ({ group: g, items: groups.get(g)! }))];
};

/** The visible rows and the loads expanded nodes still wait for. */
export function buildDbTree(input: DbTreeInput): { rows: DbTreeRow[]; needed: DbLoadRequest[] } {
  const rows: DbTreeRow[] = [];
  const needed: DbLoadRequest[] = [];
  // Empty inside of something that matches itself.
  let filter = input.filter.trim().toLowerCase();
  const matches = (name: string) => !filter || name.toLowerCase().includes(filter);
  const opened = (key: string) => input.open.has(key);
  /** The filter looks into what is folded too, unless its own name is the match. */
  const isSearched = (name: string) => !!filter && !matches(name);
  /** A row with what is in it. While a filter is set it needs a match: in its own name, which keeps all of it, or inside. */
  const container = (name: string, row: DbTreeRow, inside: () => void) => {
    const at = rows.length;
    rows.push(row);
    const outer = filter;
    const isMatch = !!filter && matches(name);
    if (isMatch) filter = '';
    inside();
    filter = outer;
    if (filter && !isMatch && rows.length === at + 1) rows.length = at;
  };
  /** Rows of a load: its status row while it is not ready, else null. */
  const pending = (key: string, depth: number, request: DbLoadRequest): DbLoad | null => {
    const load = input.loads[key];
    if (!load) { needed.push(request); rows.push({ key: `${key}#status`, depth, type: 'status', status: 'loading' }); return null; }
    if (load.status === 'loading') { rows.push({ key: `${key}#status`, depth, type: 'status', status: 'loading' }); return null; }
    if (load.status === 'error') { rows.push({ key: `${key}#status`, depth, type: 'status', status: 'error', message: load.message, retry: key }); return null; }
    return load;
  };

  const table = (ctx: Ctx, schema: string, object: DbObjectInfo, depth: number) => {
    const key = loadKey.info(ctx.connectionId, ctx.database, schema, object.name);
    const load = pending(key, depth, { kind: 'info', key, ...ctx, schema, name: object.name });
    if (!load || load.status !== 'ready') return;
    const info = load.value as DbTableInfo;
    const keys = info.constraints.filter((c) => c.type === 'p' || c.type === 'u' || c.type === 'f');
    const parts: Array<[DbPart, number]> = [['columns', info.columns.length], ['keys', keys.length], ['indexes', info.indexes.length]];
    for (const [part, count] of parts) {
      if (!count) continue;
      const pk = nodeKey.part(ctx.connectionId, ctx.database, schema, object.name, part);
      const auto = part === 'columns';
      const expanded = auto ? !input.open.has(`${pk}!`) : opened(pk);
      rows.push({ key: pk, depth, auto, type: 'part', ...ctx, schema, name: object.name, part, count, expanded });
      if (!expanded) continue;
      if (part === 'columns') for (const c of info.columns) rows.push({ key: `${pk}:${c.name}`, depth: depth + 1, type: 'column', column: c, primary: !!info.primaryKey?.includes(c.name) });
      if (part === 'keys') for (const c of keys) rows.push({ key: `${pk}:${c.name}`, depth: depth + 1, type: 'constraint', constraint: c });
      if (part === 'indexes') for (const i of info.indexes) rows.push({ key: `${pk}:${i.name}`, depth: depth + 1, type: 'index', index: i });
    }
  };

  const schemaRows = (ctx: Ctx, schema: string, depth: number) => {
    const key = loadKey.objects(ctx.connectionId, ctx.database, schema);
    const load = pending(key, depth, { kind: 'objects', key, ...ctx, schema });
    if (!load || load.status !== 'ready') return;
    const objects = load.value as DbObjectInfo[];
    const shown = objects.filter((o) => matches(o.name));
    const object = (o: DbObjectInfo, at: number) => {
      const ok = nodeKey.object(ctx.connectionId, ctx.database, schema, o.name, o.args ?? '');
      const expandable = hasColumns(o.kind);
      const isOpen = expandable && opened(ok);
      rows.push({ key: ok, depth: at, type: 'object', ...ctx, object: o, expanded: isOpen, expandable });
      if (isOpen) table(ctx, schema, o, at + 1);
    };
    for (const o of shown) if (TABLE_KINDS.includes(o.kind)) object(o, depth);
    for (const folder of FOLDERS) {
      const items = shown.filter((o) => FOLDER_KINDS[folder].includes(o.kind));
      if (!items.length) continue;
      const fk = nodeKey.folder(ctx.connectionId, ctx.database, schema, folder);
      // Closed until opened; a filter opens every folder with a match.
      const expanded = !!filter || opened(fk);
      rows.push({ key: fk, depth, type: 'folder', ...ctx, schema, folder, count: items.length, expanded });
      if (expanded) for (const o of items) object(o, depth + 1);
    }
    if (!shown.length && !filter) rows.push({ key: `${key}#empty`, depth, type: 'status', status: 'empty' });
  };

  const databaseRows = (ctx: Ctx, depth: number, mysql: boolean) => {
    // A MySQL database holds its objects itself (no schemas inside it).
    if (mysql) { schemaRows(ctx, ctx.database, depth); return; }
    const key = loadKey.schemas(ctx.connectionId, ctx.database);
    const load = pending(key, depth, { kind: 'schemas', key, ...ctx });
    if (!load || load.status !== 'ready') return;
    // User schemas first, then the system ones (pg_catalog, information_schema) when the user asked for them.
    const schemas = (load.value as DbSchemaInfo[]).filter((x) => !x.system || opened(nodeKey.system(ctx.connectionId)))
      .sort((a, b) => Number(a.system) - Number(b.system) || a.name.localeCompare(b.name));
    const user = schemas.filter((x) => !x.system);
    if (schemas.length === 1) { schemaRows(ctx, schemas[0].name, depth); return; }
    if (!schemas.length && !filter) rows.push({ key: `${key}#empty`, depth, type: 'status', status: 'empty' });
    for (const s of schemas) {
      const sk = nodeKey.schema(ctx.connectionId, ctx.database, s.name);
      // "public" (or the only user schema) starts open.
      const auto = !s.system && (s.name === 'public' || user.length === 1);
      const isUnread = !s.system && !!filter && !matches(s.name) && !input.loads[loadKey.objects(ctx.connectionId, ctx.database, s.name)];
      const isFolded = auto ? input.open.has(`${sk}!`) : !opened(sk);
      const row: DbTreeRow = { key: sk, depth, auto, type: 'schema', ...ctx, schema: s, expanded: !isFolded };
      // Too many to read them all: one nobody looked into stays, so the filter does not say that nothing is there.
      if (isFolded && isUnread && user.length > SEARCHED_SCHEMAS) { rows.push(row); continue; }
      const expanded = !isFolded || isSearched(s.name);
      container(s.name, { ...row, expanded }, () => { if (expanded) schemaRows(ctx, s.name, depth + 1); });
    }
  };

  const redisRows = (c: DbConnection, depth: number) => {
    const key = loadKey.redisDbs(c.id);
    const load = pending(key, depth, { kind: 'redisDbs', key, connectionId: c.id });
    if (!load || load.status !== 'ready') return;
    const list = load.value as RedisDbList;
    const current = c.dbIndex ?? 0;
    const count = Math.min(REDIS_MAX_DBS, Math.max(list.count ?? REDIS_DEFAULT_DBS, current + 1, ...(list.dbs ?? []).map((d) => d.index + 1)));
    const all = opened(nodeKey.system(c.id));
    for (let db = 0; db < count; db++) {
      const keys = list.dbs && (list.dbs.find((d) => d.index === db)?.keys ?? 0);
      // Every server has 16 of them and uses one or two: an empty one shows when it is asked for, in the menu or by its name.
      // One the server says nothing about is not called empty: it shows.
      if (keys === 0 && db !== current && !all && !filter) continue;
      const name = `db${db}`;
      if (matches(name)) rows.push({ key: nodeKey.redisDb(c.id, db), depth, type: 'redisDb', connectionId: c.id, db, keys });
    }
  };

  const connectionRows = (c: DbConnection, depth: number) => {
    const expanded = input.live(c.id) && (opened(nodeKey.connection(c.id)) || isSearched(c.name));
    container(c.name, { key: nodeKey.connection(c.id), depth, type: 'connection', connection: c, expanded }, () => insideConnection(c, depth, expanded));
  };
  const insideConnection = (c: DbConnection, depth: number, expanded: boolean) => {
    const ck = nodeKey.connection(c.id);
    const failure = input.failed?.[c.id];
    if (failure !== undefined && !filter && !input.live(c.id)) rows.push({ key: `${ck}#status`, depth: depth + 1, type: 'status', status: 'error', message: failure, retry: ck });
    if (expanded && c.kind === 'redis') { redisRows(c, depth + 1); return; }
    // A SQLite file is one database: its objects sit right under the connection.
    if (expanded && c.kind === 'sqlite') { schemaRows({ connectionId: c.id, database: dbDefaultDatabase(c) }, dbDefaultDatabase(c), depth + 1); return; }
    if (!expanded || !isSqlKind(c.kind)) return;
    const key = loadKey.databases(c.id);
    const load = pending(key, depth + 1, { kind: 'databases', key, connectionId: c.id });
    if (!load || load.status !== 'ready') return;
    const current = dbDefaultDatabase(c);
    const dbs = (load.value as DbDatabaseInfo[]).filter((d) => d.allowConnections && !d.isTemplate && (!d.system || d.name === current || opened(nodeKey.system(c.id))));
    if (current && !dbs.some((d) => d.name === current)) dbs.unshift({ name: current, owner: '', encoding: '', isTemplate: false, allowConnections: true, sizeBytes: null });
    if (dbs.length === 1) { databaseRows({ connectionId: c.id, database: dbs[0].name }, depth + 1, c.kind === 'mysql'); return; }
    if (!dbs.length && !filter) rows.push({ key: `${key}#empty`, depth: depth + 1, type: 'status', status: 'empty' });
    for (const d of dbs) {
      const dk = nodeKey.database(c.id, d.name);
      const isCurrent = d.name === current;
      const dbExpanded = isCurrent ? !input.open.has(`${dk}!`) || isSearched(d.name) : opened(dk);
      const row: DbTreeRow = { key: dk, depth: depth + 1, auto: isCurrent, type: 'database', connectionId: c.id, database: d.name, info: d, current: isCurrent, expanded: dbExpanded };
      container(d.name, row, () => { if (dbExpanded) databaseRows({ connectionId: c.id, database: d.name }, depth + 2, c.kind === 'mysql'); });
    }
  };

  for (const g of sortedGroups(input.connections)) {
    if (g.group === null) { for (const c of g.items) connectionRows(c, 0); continue; }
    const gk = nodeKey.group(g.group);
    const expanded = !input.open.has(`${gk}!`) || isSearched(g.group);
    container(g.group, { key: gk, depth: 0, auto: true, type: 'group', name: g.group, expanded, count: g.items.length }, () => { if (expanded) for (const c of g.items) connectionRows(c, 1); });
  }
  if (filter && !rows.length && input.connections.length) rows.push({ key: '#unmatched', depth: 0, type: 'status', status: 'empty', unmatched: true });
  return { rows, needed };
}

/** Opens or folds a row: a node that starts open (`auto`) remembers "<key>!" when folded, the others their key when opened. */
export function toggleNode(open: ReadonlySet<string>, row: DbTreeRow): Set<string> {
  const next = new Set(open);
  const mark = row.auto ? `${row.key}!` : row.key;
  if (next.has(mark)) next.delete(mark); else next.add(mark);
  return next;
}
