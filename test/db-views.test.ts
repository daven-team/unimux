// @vitest-environment jsdom
// The databases as they are used (1.3.0): the tree with its preview tabs, the first connection, the form of a connection beside
// an open table, one table with its states, and a SQL editor. The database itself is played by the test.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const editor = vi.hoisted(() => ({ text: '', run: null as any }));
vi.mock('../src/renderer/src/components/db/SqlEditor', () => ({
  SqlEditor: ({ onApi, onRun, text }: any) => {
    editor.run = onRun;
    onApi?.({ focus() {}, select() {}, markError() {}, insert: (t: string) => ({ from: 0, to: t.length }), request: (kind: string) => ({ kind, text, from: 0, to: 0, cursor: 0 }) });
    return null;
  },
}));
vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const [A, B, C] = ['1', '2', '3'].map((n) => n.repeat(8) + '-1111-4111-8111-111111111111');
const connection = (id = A, patch: object = {}) => ({ id, kind: 'postgres', name: 'atlas', host: 'localhost', port: 5432, user: 'u', database: 'shop', tls: 'disable', ssh: null, readOnly: false, createdAt: 0, updatedAt: 0, ...patch });
const column = (name: string, position: number, typeName = 'text', kind = 'text') => ({ name, position, typeName, typeOid: 1, kind, nullable: true, default: null, identity: false, generated: false });
const COLUMNS = [column('id', 1, 'integer', 'int'), column('name', 2), column('price', 3, 'numeric', 'numeric')];

/** The server of the tests: what it answers, and what it was asked. */
const server = { refuses: false, holds: false, holdsConnect: false, asks: false, fails: null as null | { error: string; server?: object }, total: 0, columns: null as null | object[], rows: [['1', 'lamp', '9.50'], ['2', 'desk', '120.00']] as unknown[][], readOnly: false, script: null as null | ((queryId: string, sql: string) => object[]) };
const events: Record<string, Array<(...args: unknown[]) => void>> = {};
const emit = (name: string, ...args: unknown[]) => events[name]?.forEach((fn) => fn(...args));
let port: MessagePort;
const held: Array<() => void> = [];
const answer = (queryId: string, messages: object[]) => messages.forEach((m) => port.postMessage({ queryId, ...m }));
const page = (queryId: string, offset = 0) => answer(queryId, server.fails ? [{ t: 'statementError', index: 0, ...server.fails, timeMs: 1 }, { t: 'queryEnd', timeMs: 1, cancelled: false }] : server.total ? [
  { t: 'columns', index: 0, columns: COLUMNS }, { t: 'rows', index: 0, rows: Array.from({ length: Math.max(0, Math.min(100, server.total - offset)) }, (_, i) => [String(offset + i + 1), 'x', '1.00']) },
  { t: 'statementEnd', index: 0, command: 'SELECT', rowCount: 0, hasMore: server.total > offset + 100, timeMs: 4 }, { t: 'queryEnd', timeMs: 4, cancelled: false },
] : [
  { t: 'columns', index: 0, columns: server.columns ?? COLUMNS }, { t: 'rows', index: 0, rows: server.rows }, { t: 'statementEnd', index: 0, command: 'SELECT', rowCount: server.rows.length, hasMore: false, timeMs: 4 }, { t: 'queryEnd', timeMs: 4, cancelled: false },
]);
let opened = 0;
const ok = (value?: unknown) => ({ ok: true, value });
const pg = {
  databases: vi.fn(async () => ok([{ name: 'shop', owner: 'u', encoding: 'UTF8', isTemplate: false, allowConnections: true, sizeBytes: null }])),
  schemas: vi.fn(async () => ok([{ name: 'pg_catalog', owner: 'u', system: true }, { name: 'public', owner: 'u', system: false }])),
  objects: vi.fn(async (_: string, schema: string) => ok(['customers', 'orders', 'products'].map((name) => ({ schema, name, kind: 'table', oid: 1 })))),
  tableInfo: vi.fn(async (_: string, schema: string, name: string) => ok({ schema, name, kind: 'table', oid: 1, rowEstimate: 2, columns: COLUMNS, primaryKey: ['id'], uniqueKeys: [], editKey: ['id'], indexes: [], constraints: [] })),
  tablePage: vi.fn(async (_: string, request: any) => { if (server.holds) held.push(() => page(request.queryId, request.offset)); else setTimeout(() => page(request.queryId, request.offset)); return { ok: true }; }),
  query: vi.fn(async (_: string, { queryId, sql }: any) => { const send = () => answer(queryId, server.script!(queryId, sql)); if (server.holds) held.push(send); else setTimeout(send); return { ok: true }; }),
  cancel: vi.fn(async () => ({ ok: true })), ddl: vi.fn(async () => ok('CREATE SEQUENCE s;')), applyEdits: vi.fn(async (_: string, request: any) => { server.total -= request.edits.length; return ok({ affected: request.edits.length }); }),
  transaction: vi.fn(async (id: string, what: string) => { setTx(id, what === 'begin' ? 'transaction' : 'idle'); return { ok: true }; }),
};
const saveConnection = vi.fn(async (input: any) => {
  const now = saved();
  if (input.id && !now.some((c) => c.id === input.id)) return { ok: false, error: 'notFound' };
  const id = input.id ?? [A, B, C].find((free) => !now.some((c) => c.id === free));
  const one = connection(id, { ...input, id, updatedAt: Date.now() });
  setSaved([...now.filter((c) => c.id !== id), one]);
  return { ok: true, connection: one };
});
const saved = (): any[] => store.useStore.getState().s.dbConnections;
const setSaved = (list: object[]) => store.useStore.setState((st: any) => ({ s: { ...st.s, dbConnections: list } }));
const sessions = (): any[] => Object.values(client.useDbStore.getState().sessions);
const setTx = (id: string, tx: string) => emit('db:session', { ...client.useDbStore.getState().sessions[id], tx });
const closeSessions = (connectionId: string) => { for (const s of sessions()) if (s.connectionId === connectionId) emit('db:session', { ...s, state: 'closed' }); };
const deleteConnection = vi.fn(async (id: string) => { closeSessions(id); setSaved(saved().filter((c) => c.id !== id)); return { ok: true }; });
const db = {
  vaultInfo: async () => ({ storage: 'dpapi', saved: [], locked: [], readOnly: false }), sessions: async () => ({ sessions: [], prompts: [] }), pg, saveConnection, deleteConnection,
  testConnection: vi.fn(async () => ({ ok: true, serverVersion: '16.2', timeMs: 5 })),
  history: { list: vi.fn(async () => ({ enabled: true, entries: [{ id: 'h', sql: 'select 7', at: Date.now(), ok: true, timeMs: 3, rows: 3, star: true }] })), record: async () => ({}) },
  connect: vi.fn(async (connectionId: string) => {
    const id = `s${++opened}`;
    const session = { id, connectionId, kind: 'postgres', state: 'connected', phase: 'ready', since: 1, database: 'shop', readOnly: server.readOnly, tx: 'idle' };
    const { asks } = server;
    const done = () => emit('db:session', server.refuses ? { ...session, state: 'closed', error: 'connectionRefused', message: 'ECONNREFUSED' } : session);
    if (asks) setTimeout(() => { emit('db:session', { ...session, state: 'connecting' }); emit('db:prompt', id, { id: 'p', kind: 'dbPassword', connectionName: 'x', user: 'u', endpoint: 'e', canSave: true, retry: false }); });
    if (server.holdsConnect || asks) held.push(done); else setTimeout(done);
    return { ok: true, sessionId: id };
  }),
  disconnect: async () => ({ ok: true }),
};

let h: any; let store: any; let files: any; let right: any; let forms: any; let tabs: any; let client: any; let connections: any; let parts: any;
let mounted: Mounted | null = null;
beforeAll(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = {
    platform: 'win32', on: (name: string, fn: never) => { (events[name] ??= []).push(fn); return () => undefined; },
    applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined), setQuitGuard: () => undefined,
    db: new Proxy(db, { get: (t, key) => (key in t ? t[key as keyof typeof t] : async () => undefined) }),
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  files = await load('files');
  right = await load('shell/rightPanelStore');
  forms = await load('shell/formStore');
  tabs = await load('db/tabs');
  client = await load('db/dbClient');
  connections = await load('db/connections');
  parts = {
    DbPanel: (await load('components/db/DbPanel')).DbPanel, DbPanelActions: (await load('components/db/DbPanelActions')).DbPanelActions, DbTabView: (await load('components/db/DbTabView')).DbTabView,
    RightPanel: (await load('shell/RightPanel')).RightPanel, FormHost: (await load('shell/FormHost')).FormHost, ContextMenuHost: (await load('ui/ContextMenu')).ContextMenuHost,
  };
  const channel = new MessageChannel();
  port = channel.port1 as never;
  window.dispatchEvent(Object.assign(new Event('message'), { source: window, data: 'mc:db-port', ports: [channel.port2] }));
}, 120000);

const run = (change: () => unknown) => act(async () => { await change(); });
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const action = (id: string) => document.querySelector<HTMLButtonElement>(`[data-action="${id}"]`);
const click = (el: Element | null, detail = 1) => run(() => el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail })));
const until = (check: () => void) => vi.waitFor(async () => { await act(async () => undefined); check(); }, { timeout: 4000 });
const row = (name: string) => all('db-name').find((el) => el.textContent === name)?.closest<HTMLElement>('[role="treeitem"]') ?? null;
const docs = () => files.useFileStore.getState().documents;
const names = () => docs().map((d: any) => d.name);
const front = () => files.useFileStore.getState().activeFileId;
/** An item of "..." in the head of the work, or of the right panel. */
const choose = async (id: string, from = 'db-more') => { await click(get(from)); await click(action(id)); };
const openTable = async (name = 'products') => { await run(() => { tabs.openTableTab(A, 'shop', 'public', name, 'table'); }); };
const drawn = () => until(() => expect(all('db-gcell').length).toBeGreaterThan(0));

function Work() {
  const active = files.useFileStore((st: any) => st.activeFileId);
  const isForm = forms.useForms((st: any) => st.front !== null);
  return h('div', null, h(parts.DbPanelActions), h(parts.DbPanel), h(parts.FormHost, { active: isForm }), !isForm && active && h(parts.DbTabView, { key: active }), h(parts.RightPanel), h(parts.ContextMenuHost));
}
async function start(list: object[] = [connection()]): Promise<void> {
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, dbConnections: list, sshHosts: [], settings: { ...st.s.settings, language: 'en', appMode: 'cli' } } }));
  mounted = await mount(h(Work));
}
beforeEach(() => {
  Object.assign(server, { refuses: false, holds: false, holdsConnect: false, asks: false, fails: null, total: 0, columns: null, readOnly: false, script: null, rows: [['1', 'lamp', '9.50'], ['2', 'desk', '120.00']] });
  held.length = 0;
  store.setUi({ dialog: null, settingsActive: false, railView: null });
  files.useFileStore.setState({ documents: [], activeFileId: null });
  tabs.useDbTabs.setState({}, true);
  client.useDbStore.setState({ sessions: {}, prompts: {}, shared: {}, tabSessions: {}, loads: {}, open: [], filter: '' });
  forms.useForms.setState({ open: [], front: null });
  connections.useConnectionForms.setState({ open: null, trying: null });
  right.useRightPanel.setState({ tab: null, details: {}, hidden: null, available: 1400, last: 'right' });
  vi.clearAllMocks();
});
// Nobody waits for a connection of the test before.
afterEach(async () => { await run(() => held.splice(0).forEach((send) => send())); await mounted?.unmount(); mounted = null; });

describe('the tree', () => {
  const openConnection = async () => {
    await start();
    await click(row('atlas'));
    await until(() => expect(row('products')).not.toBeNull());
  };

  it('shows the tables right under their connection, and nothing of the server itself', async () => {
    await openConnection();
    expect(all('db-name').map((el) => el.textContent)).toEqual(['atlas', 'customers', 'orders', 'products']);
    expect(await axeViolations(get('db-panel')!)).toEqual([]);
  });

  it('opens a table for a look with one click, and keeps it with two, reading it once', async () => {
    await openConnection();
    await click(row('orders'));
    await click(row('customers'));
    expect(names()).toEqual(['customers']);
    // The first one may have been read as well before the second click came.
    const read = () => pg.tablePage.mock.calls.map(([, r]) => r.table).filter((table) => table !== 'orders');
    await until(() => expect(read()).toEqual(['customers']));
    await click(row('products'), 1);
    await click(row('products'), 2);
    await run(() => row('products')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await drawn();
    expect(names()).toEqual(['products']);
    expect(read()).toEqual(['customers', 'products']);
    // It stays now: the next look takes a place of its own.
    await click(row('orders'));
    expect(names()).toEqual(['products', 'orders']);
  });

  it('says in one row that a connection failed, with the whole reason in its title, and tries again', async () => {
    server.refuses = true;
    await start();
    await click(row('atlas'));
    await until(() => expect(document.querySelector('.db-retry')).not.toBeNull());
    expect(document.querySelector('.db-retry')!.closest('[title]')!.getAttribute('title')).toContain('ECONNREFUSED');
    server.refuses = false;
    await click(document.querySelector('.db-retry')!.closest('[role="treeitem"]'));
    await until(() => expect(row('products')).not.toBeNull());
    expect(document.querySelector('.db-retry')).toBeNull();
  });

  it('tells the reason without a pointer: once by itself, in the name of the row and behind "Details"', async () => {
    server.refuses = true;
    await start();
    await click(row('atlas'));
    await until(() => expect(document.querySelector('.db-retry')).not.toBeNull());
    const failed = document.querySelector('.db-retry')!.closest('[role="treeitem"]')!;
    expect(failed.getAttribute('aria-label')).toContain('ECONNREFUSED');
    expect([get('db-tree-news')!.getAttribute('role'), get('db-tree-news')!.textContent]).toEqual(['status', expect.stringContaining('ECONNREFUSED')]);
    vi.stubGlobal('CSS', { escape: (text: string) => text.replace(/["\\]/g, '\\$&') });
    const tree = get('db-tree')!;
    await press(tree, 'ArrowDown');
    await press(tree, 'F10', { shiftKey: true });
    await click(action('details'));
    expect(store.getUi().dialog).toMatchObject({ title: 'Could not connect to atlas', body: expect.stringContaining('ECONNREFUSED') });
    server.refuses = false;
    await run(() => store.getUi().dialog.onChoose('retry'));
    await until(() => expect(row('products')).not.toBeNull());
    expect(get('db-tree-news')!.textContent).toBe('');
  });

  it('forgets a failure once the connection worked, or has other values', async () => {
    server.refuses = true;
    await start();
    await click(row('atlas'));
    await until(() => expect(document.querySelector('.db-retry')).not.toBeNull());
    server.refuses = false;
    await openTable();
    await drawn();
    await run(() => closeSessions(A));
    expect(document.querySelector('.db-retry')).toBeNull();
    server.refuses = true;
    await click(row('atlas'));
    await until(() => expect(document.querySelector('.db-retry')).not.toBeNull());
    await run(() => saveConnection({ ...saved()[0], host: 'elsewhere' }));
    expect(document.querySelector('.db-retry')).toBeNull();
  });

  it('says that nothing matches, and finds a connection by its name', async () => {
    await start([connection(), connection(B, { name: 'other' })]);
    await click(row('atlas'));
    await until(() => expect(row('products')).not.toBeNull());
    await typeInto(get<HTMLInputElement>('db-filter')!, 'oth');
    expect(all('db-name').map((el) => el.textContent)).toEqual(['other']);
    await typeInto(get<HTMLInputElement>('db-filter')!, 'nowhere');
    expect(all('db-name').map((el) => el.textContent)).toEqual(['Nothing matches']);
  });

  it('reads the text of a sequence once for a double click', async () => {
    pg.objects.mockResolvedValueOnce(ok([{ schema: 'public', name: 's', kind: 'sequence', oid: 1 }, { schema: 'public', name: 't', kind: 'table', oid: 2 }]) as never);
    await start();
    await click(row('atlas'));
    await until(() => expect(row('Sequences')).not.toBeNull());
    await click(row('Sequences'));
    await click(row('s'), 1);
    await click(row('s'), 2);
    await run(() => row('s')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await until(() => expect(action('open-sql')).not.toBeNull());
    expect(pg.ddl).toHaveBeenCalledTimes(1);
    await press(document.querySelector('[data-kind="ddl"]')!, 'F5');
    await until(() => expect(pg.ddl).toHaveBeenCalledTimes(2));
  });
});

const newForm = async () => {
  await start([]);
  await run(() => connections.openNewConnection('postgres'));
  await until(() => expect(get('dialog-db-connection')).not.toBeNull());
};

describe('a new connection', () => {
  it('starts with the four kinds in the work when there is none, and leaves with the panel', async () => {
    await start([]);
    await until(() => expect(get('db-empty')).not.toBeNull());
    expect(get('db-panel')!.contains(get('db-empty'))).toBe(false);
    expect([...get('db-empty')!.querySelectorAll('button')].map((el) => el.textContent)).toEqual(['PostgreSQL', 'MySQL', 'SQLite', 'Redis']);
    expect(get('dialog-db-connection')).toBeNull();
    await click([...get('db-empty')!.querySelectorAll('button')][1]);
    expect(get<HTMLInputElement>('db-field-port')!.value).toBe('3306');
    expect(await axeViolations(get('db-editor')!)).toEqual([]);
  });

  it('keeps what was typed when another kind is chosen, and takes the defaults of that kind', () => {
    const { draft } = connections.newEdit();
    const typed = { ...draft, host: 'db.example.org', user: 'me' };
    expect(connections.withKind(typed, 'mysql')).toMatchObject({ kind: 'mysql', host: 'db.example.org', user: 'me', port: '3306' });
    expect(connections.withKind({ ...typed, port: '7000' }, 'mysql').port).toBe('7000');
    expect(connections.withKind(connections.withKind(draft, 'redis'), 'postgres')).toEqual(draft);
  });

  it('opens the tree and the first table after "Connect"', async () => {
    await start([]);
    await run(() => connections.openNewConnection('postgres'));
    await until(() => expect(get('dialog-db-connection')).not.toBeNull());
    await click(get('dialog-db-connection-save'));
    await until(() => expect(names()).toEqual(['customers']));
    expect(forms.useForms.getState().open).toEqual([]);
    expect(row('customers')!.getAttribute('aria-selected')).toBe('true');
    await drawn();
  });

  it('asks before a form with something typed in it closes, and goes without a question otherwise', async () => {
    await start([]);
    await run(() => connections.openNewConnection('postgres'));
    await until(() => expect(get('dialog-db-connection')).not.toBeNull());
    await typeInto(get<HTMLInputElement>('db-field-host')!, 'db.example.org');
    await run(() => { void forms.closeForm('dbConnection'); });
    expect(store.getUi().dialog).not.toBeNull();
    await run(() => store.getUi().dialog.onChoose(null));
    expect(get<HTMLInputElement>('db-field-host')!.value).toBe('db.example.org');
    await typeInto(get<HTMLInputElement>('db-field-host')!, 'localhost');
    await run(() => { void forms.closeForm('dbConnection'); });
    expect(forms.useForms.getState().open).toEqual([]);
  });

  it('says why it could not connect, and leaves nothing in the list until the values are right', async () => {
    server.refuses = true;
    await start([]);
    await run(() => connections.openNewConnection('postgres'));
    await until(() => expect(get('dialog-db-connection')).not.toBeNull());
    await click(get('dialog-db-connection-save'));
    await until(() => expect(get('db-connect-problem')?.textContent).toContain('ECONNREFUSED'));
    expect([saved(), row('localhost'), forms.useForms.getState().open.length]).toEqual([[], null, 1]);
    server.refuses = false;
    // The kind may have been the mistake.
    expect(get<HTMLButtonElement>('db-kind-mysql')!.disabled).toBe(false);
    await typeInto(get<HTMLInputElement>('db-field-host')!, '127.0.0.1');
    expect(get('db-connect-problem')).toBeNull();
    await click(get('dialog-db-connection-save'));
    await until(() => expect(names()).toEqual(['customers']));
    expect(saveConnection.mock.calls.map(([input]) => [input.id, input.host])).toEqual([[undefined, 'localhost'], [undefined, '127.0.0.1']]);
    expect(saved().map((c) => c.host)).toEqual(['127.0.0.1']);
  });

  it('keeps the typed password after a failure, asks before it is lost, and can save for a server that is off', async () => {
    server.refuses = true;
    await newForm();
    await typeInto(get<HTMLInputElement>('db-field-password')!, 'pw');
    await click(get('dialog-db-connection-save'));
    await until(() => expect(get('db-save-anyway')).not.toBeNull());
    expect(get<HTMLInputElement>('db-field-password')!.value).toBe('pw');
    await run(() => { void forms.closeForm('dbConnection'); });
    expect(store.getUi().dialog).not.toBeNull();
    await run(() => store.getUi().dialog.onChoose(null));
    await click(get('db-save-anyway'));
    expect(saveConnection.mock.calls.at(-1)).toMatchObject([{ host: 'localhost' }, { set: 'pw' }]);
    expect([forms.useForms.getState().open, row('localhost') !== null]).toEqual([[], true]);
  });

  it('asks for the login in the form while that is in front, and beside the tree when it is not', async () => {
    server.asks = true;
    await start([connection(B, { name: 'other' })]);
    await run(() => connections.openNewConnection('postgres'));
    await until(() => expect(get('dialog-db-connection')).not.toBeNull());
    await click(get('dialog-db-connection-save'));
    await until(() => expect(all('db-login')).toHaveLength(1));
    expect([get('new-form-dbConnection')!.contains(get('db-login')), row('localhost')]).toEqual([true, null]);
    await run(() => forms.useForms.setState({ front: null }));
    expect(all('db-panel-login')).toHaveLength(1);
    await run(() => forms.useForms.setState({ front: 'dbConnection' }));
    server.refuses = true;
    await run(() => held.shift()!());
    await until(() => expect(get('db-connect-problem')).not.toBeNull());
    // A question of a connection from the tree, with the failed form still open.
    await click(row('other'));
    await until(() => expect(all('db-login')).toHaveLength(1));
    expect(get('db-panel')!.contains(get('db-login'))).toBe(true);
  });

  it('asks beside the tree when the table that would ask lies behind a form', async () => {
    server.asks = true;
    await start();
    await openTable();
    await until(() => expect(all('db-login')).toHaveLength(1));
    expect(get('db-panel')!.contains(get('db-login'))).toBe(false);
    await run(() => connections.openNewConnection('postgres'));
    expect(all('db-login')).toHaveLength(1);
    expect(get('db-panel')!.contains(get('db-login'))).toBe(true);
  });

  it('leaves another form alone when the one that connects was closed', async () => {
    server.holdsConnect = true;
    await newForm();
    await click(get('dialog-db-connection-save'));
    await until(() => expect(held).toHaveLength(1));
    // What is typed while it connects would not be connected.
    expect(get<HTMLInputElement>('db-field-host')!.readOnly).toBe(true);
    await run(() => forms.closeForm('dbConnection'));
    await run(() => connections.openNewConnection('postgres'));
    await until(() => expect(get('db-field-host')).not.toBeNull());
    await typeInto(get<HTMLInputElement>('db-field-host')!, 'db.example.org');
    await run(() => held[0]());
    await run(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect([get<HTMLInputElement>('db-field-host')?.value, names(), saved()]).toEqual(['db.example.org', [], []]);
  });

  it('does not take the user out of Settings or a page when it is done', async () => {
    for (const ui of [{ settingsActive: true }, { railView: 'dashboard' }]) {
      server.holdsConnect = true;
      setSaved([]);
      await mounted?.unmount();
      await newForm();
      await click(get('dialog-db-connection-save'));
      await until(() => expect(held).toHaveLength(1));
      await run(() => store.setUi(ui));
      await run(() => held.shift()!());
      await until(() => expect(forms.useForms.getState().open).toEqual([]));
      expect(store.getUi()).toMatchObject(ui);
      expect([names(), saved().length]).toEqual([[], 1]);
      store.setUi({ settingsActive: false, railView: null });
      closeSessions(A);
    }
  });

  it('gives the focus to the table it opens', async () => {
    await newForm();
    await run(() => get('dialog-db-connection-save')!.focus());
    await click(get('dialog-db-connection-save'));
    await drawn();
    await until(() => expect(document.activeElement).toBe(get('db-grid')));
  });

  it('keeps the arrows in the choice of the kind, past the fields each kind brings', async () => {
    await newForm();
    expect(document.activeElement).toBe(get('db-field-host'));
    await run(() => get('db-kind-postgres')!.focus());
    for (let i = 0; i < 3; i++) await press(document.activeElement!, 'ArrowRight');
    expect(document.activeElement).toBe(get('db-kind-redis'));
    expect(get('db-kind-redis')!.getAttribute('aria-checked')).toBe('true');
  });

  it('keeps the typed address when it goes through an SSH host, and back', () => {
    const { draft } = connections.newEdit();
    const typed = { ...draft, host: 'db.example.org', port: '6000' };
    const there = connections.withTunnel(typed, 'h');
    expect(there).toMatchObject({ sshHostId: 'h', sshDbHost: 'db.example.org', sshDbPort: '6000' });
    expect(connections.withTunnel(there, null)).toEqual(typed);
    expect(connections.withTunnel({ ...there, sshDbHost: '10.0.0.5' }, null)).toMatchObject({ host: '10.0.0.5', port: '6000', sshDbHost: '127.0.0.1' });
    // Nothing typed: the usual address of a server behind SSH.
    expect(connections.withTunnel(draft, 'h')).toMatchObject({ sshDbHost: '127.0.0.1', sshDbPort: '5432' });
  });
});

describe('the form of a saved connection', () => {
  const change = async () => {
    await start();
    await openTable();
    await drawn();
    await run(() => tabs.setStaged(front(), { updates: [{ key: { id: '1' }, set: { name: 'x' }, original: { name: 'lamp' } }], inserts: [], deletes: [] }));
    await click(get(`db-edit-${A}`));
    await until(() => expect(get('dialog-db-connection')).not.toBeNull());
  };

  it('opens on the right with the pencil, beside a table with changes, and both keep what was typed', async () => {
    await change();
    await typeInto(get<HTMLInputElement>('db-field-host')!, 'elsewhere');
    expect(get('db-field-pending')!.textContent).toBe('1 change');
    // Another tab in front and back again: the form and the changes are still there.
    await openTable('orders');
    await run(() => files.activateFile(docs()[0].id));
    expect([get<HTMLInputElement>('db-field-host')!.value, get('db-field-pending')!.textContent]).toEqual(['elsewhere', '1 change']);
  });

  it('is not hidden under a value of the table', async () => {
    await start();
    await openTable();
    await drawn();
    await rightClick(all('db-gcell')[1]);
    await click(action('show-value'));
    await until(() => expect(right.frameNow().view.detail.kind).toBe('dbValue'));
    await click(get(`db-edit-${A}`));
    await until(() => expect(get('dialog-db-connection')).not.toBeNull());
    expect(right.frameNow().view.detail.kind).toBe('dbConnection');
  });

  it('asks before the typed values are thrown away', async () => {
    await change();
    await typeInto(get<HTMLInputElement>('db-field-host')!, 'elsewhere');
    let isClosed: unknown;
    await run(() => { isClosed = right.closeDetail(right.frameNow().view.detail.owner); });
    expect(store.getUi().dialog).not.toBeNull();
    await run(() => store.getUi().dialog.onChoose(null));
    expect(await isClosed).toBe(false);
    expect(get<HTMLInputElement>('db-field-host')!.value).toBe('elsewhere');
  });

  it('saves the same connection and closes', async () => {
    await change();
    await typeInto(get<HTMLInputElement>('db-field-host')!, 'elsewhere');
    await click(get('dialog-db-connection-save'));
    expect(saveConnection.mock.calls[0][0]).toMatchObject({ id: A, host: 'elsewhere' });
    expect(get('dialog-db-connection')).toBeNull();
    expect(get('db-field-pending')!.textContent).toBe('1 change');
  });
});

const rightClick = (el: Element) => run(() => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 10, clientY: 10 })));

describe('a table', () => {
  it('has a menu for the row under the pointer, whatever was chosen before', async () => {
    await start();
    await openTable();
    await drawn();
    const cells = () => all('db-gcell');
    await rightClick(cells()[1]);
    expect(action('delete-rows')!.textContent).toBe('Delete row');
    await press(document.activeElement!, 'Escape');
    await run(() => cells()[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    await rightClick(cells()[COLUMNS.length + 1]);
    await click(action('delete-rows'));
    expect(tabs.stagedOf(front()).deletes.map((d: any) => d.key)).toEqual([{ id: '2' }]);
    // From the narrow column the whole selection counts, if the row belongs to it.
    const marks = all('db-rn').filter((el) => el.closest('[data-testid^="db-row-"]'));
    await run(() => marks[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    await run(() => marks[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, shiftKey: true })));
    await run(() => marks[1].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 })));
    await rightClick(marks[1]);
    expect(['duplicate-rows', 'delete-rows'].map((id) => action(id)!.textContent)).toEqual(['Duplicate rows', 'Delete rows']);
  });

  it('goes back a page when the last one was deleted, and never calls such a table empty', async () => {
    server.total = 102;
    await start();
    await openTable();
    await drawn();
    await click(action('next-page'));
    await until(() => expect(get('db-field-pageinfo')!.textContent).toBe('101-102 of 102'));
    await run(() => tabs.setStaged(front(), { updates: [], inserts: [], deletes: [{ key: { id: '101' } }, { key: { id: '102' } }] }));
    await click(action('save'));
    await until(() => expect(get('db-field-pageinfo')?.textContent).toBe('100 rows'));
    expect(get('db-grid')!.parentElement!.textContent).not.toContain('empty');
    expect(get('db-notice')!.textContent).toContain('2');
  });

  it('counts the rows on the screen, not those of a page that did not come', async () => {
    server.total = 102;
    await start();
    await openTable();
    await drawn();
    server.fails = { error: 'statementTimeout' };
    await click(action('next-page'));
    await until(() => expect(get('db-field-error')).not.toBeNull());
    expect(get('db-field-pageinfo')!.textContent).toMatch(/^1-100/);
    // The page that was asked for is tried again.
    server.fails = null;
    await click([...get('db-field-error')!.querySelectorAll('button')].find((el) => el.textContent === 'Try again')!);
    await until(() => expect(get('db-field-pageinfo')!.textContent).toBe('101-102 of 102'));
  });

  it('offers to clear the filter only when the filter is what is wrong', async () => {
    await start();
    await openTable();
    await drawn();
    const way = async (fails: typeof server.fails, key: string, on: string) => {
      server.fails = fails;
      await press(get(on)!, key);
      await until(() => expect(get('db-grid')!.getAttribute('aria-busy')).toBeNull());
      return [...get('db-field-error')!.querySelectorAll('button')].map((el) => el.textContent);
    };
    await typeInto(get<HTMLInputElement>('db-field-where')!, 'prize > 1');
    expect(await way({ error: 'server', server: { message: 'no column', code: '42703' } }, 'Enter', 'db-field-where')).toEqual(['Clear filter']);
    expect(await way({ error: 'statementTimeout' }, 'F5', 'db-grid')).toEqual(['Try again']);
    expect(await way({ error: 'server', server: { message: 'denied', code: '42501' } }, 'F5', 'db-grid')).toEqual(['Try again']);
  });

  it('shows a filter that works in this table as the example', async () => {
    await start();
    await openTable();
    await drawn();
    expect(get<HTMLInputElement>('db-field-where')!.placeholder).toBe('Filter: price > 100');
    const others = [[column('id', 1, 'integer', 'int'), column('unitsLeft', 2, 'integer', 'int')], [column('id', 1, 'integer', 'int')], [column('name', 1)]];
    const examples = [];
    for (const columns of others) {
      server.columns = columns;
      server.rows = [];
      await press(get('db-grid')!, 'F5');
      await until(() => expect(get('db-grid')!.getAttribute('aria-busy')).toBeNull());
      examples.push(get<HTMLInputElement>('db-field-where')!.placeholder);
    }
    expect(examples).toEqual(['Filter: "unitsLeft" > 100', 'Filter: id > 100', 'Filter']);
  });

  it('has one head with few controls, a foot with the rows, and the rest behind "..."', async () => {
    await start();
    await openTable();
    await drawn();
    expect(get('db-tab-head')!.querySelectorAll('button, input').length).toBeLessThanOrEqual(6);
    expect(get('db-field-pageinfo')!.textContent).toBe('2 rows');
    expect([action('prev-page'), action('next-page'), get('db-save-bar')]).toEqual([null, null, null]);
    await click(get('db-more'));
    expect([...document.querySelectorAll('[role="menu"] [data-action]')].map((el) => el.getAttribute('data-action'))).toEqual(['refresh', 'page-size', 'export', 'show-ddl', 'connection-info']);
    await click(action('connection-info'));
    expect(get('dialog-db-info')!.textContent).toContain('localhost');
  });

  it('keeps the rows on the screen while it reads them again', async () => {
    await start();
    await openTable();
    await drawn();
    server.holds = true;
    server.rows = [['9', 'chair', '3.00']];
    await press(get('db-grid')!, 'F5');
    expect(get('db-grid')!.getAttribute('aria-busy')).toBe('true');
    expect(all('db-gcell')[1].textContent).toBe('lamp');
    await until(() => expect(held).toHaveLength(1));
    held[0]();
    await until(() => expect(all('db-gcell')[1].textContent).toBe('chair'));
  });

  it('keeps the column of the key in place, unless it would take the room of the others', async () => {
    await start();
    await openTable();
    await drawn();
    const pinned = () => [...document.querySelectorAll('.is-pinned')].map((el) => el.textContent);
    expect(pinned()).toEqual([]); // jsdom gives the grid no width
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
    await run(() => get('db-grid')!.dispatchEvent(new Event('scroll', { bubbles: true })));
    expect(pinned()).toEqual(['idinteger', '1', '2']);
    width.mockReturnValue(150);
    await run(() => get('db-grid')!.dispatchEvent(new Event('scroll', { bubbles: true })));
    expect(pinned()).toEqual([]);
    width.mockRestore();
  });

  it('says that it is empty, and that nothing passes the filter, with the way out', async () => {
    server.rows = [];
    await start();
    await openTable();
    await until(() => expect(get('db-grid')!.parentElement!.textContent).toContain('The table is empty'));
    await typeInto(get<HTMLInputElement>('db-field-where')!, 'price > 1000');
    await press(get('db-field-where')!, 'Enter');
    await until(() => expect(get('db-grid')!.parentElement!.textContent).toContain('Clear filter'));
    expect(pg.tablePage.mock.calls.at(-1)![1].filter).toBe('price > 1000');
    server.rows = [['1', 'lamp', '9.50']];
    await click([...document.querySelectorAll('.db-middle button')].find((el) => el.textContent === 'Clear filter')!);
    await drawn();
    expect([get<HTMLInputElement>('db-field-where')!.value, pg.tablePage.mock.calls.at(-1)![1].filter]).toEqual(['', undefined]);
  });

  it('says in the middle that there is no connection, and tries again', async () => {
    server.refuses = true;
    await start();
    await openTable();
    await until(() => expect(get('db-field-error')?.textContent).toContain('Could not connect to atlas'));
    expect(get('db-field-error')!.textContent).not.toContain('ECONNREFUSED');
    await click([...get('db-field-error')!.querySelectorAll('button')][1]);
    expect(get('db-field-error')!.textContent).toContain('ECONNREFUSED');
    expect([get('db-field-where'), action('add-row')]).toEqual([null, null]);
    server.refuses = false;
    await click(action('retry'));
    await drawn();
  });

  it('shows the bar that saves only with changes', async () => {
    await start();
    await openTable();
    await drawn();
    await click(action('add-row'));
    expect(get('db-save-bar')!.textContent).toContain('1 change');
    expect(['show-sql', 'discard', 'save'].map((id) => action(id)!.textContent)).toEqual(['Show SQL', 'Discard changes', 'Save changes']);
    expect(document.querySelector('[data-testid^="db-row-"][data-state]')!.getAttribute('data-state')).toBe('inserted');
    expect(get('db-foot')).toBeNull();
  });

  it('has a lock and nothing to write with on a read-only connection', async () => {
    server.readOnly = true;
    await start([connection(A, { readOnly: true })]);
    await openTable();
    await drawn();
    expect(get('db-field-ro')!.textContent).toBe('Read-only');
    expect(action('add-row')).toBeNull();
    await run(() => all('db-gcell')[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    expect(get('db-cell-editor')).toBeNull();
  });
});

describe('a SQL editor', () => {
  const answerRows = () => [{ t: 'statement', index: 0, start: 0, end: 8 }, { t: 'columns', index: 0, columns: COLUMNS }, { t: 'rows', index: 0, rows: server.rows }, { t: 'statementEnd', index: 0, command: 'SELECT', rowCount: 2, hasMore: false, timeMs: 7 }, { t: 'queryEnd', timeMs: 7, cancelled: false }];
  const openSql = async (text = 'select 1') => { await start(); await run(() => { tabs.openSqlTab(A, 'shop', text); }); };

  it('has no lower half before the first run, and one button that runs and then stops', async () => {
    server.script = answerRows;
    server.holds = true;
    await openSql();
    expect([get('db-results'), get('db-foot'), action('cancel')]).toEqual([null, null, null]);
    await click(action('run'));
    await until(() => expect(held).toHaveLength(1));
    expect(action('run')).toBeNull();
    await click(action('cancel'));
    expect(pg.cancel).toHaveBeenCalledTimes(1);
    held[0]();
    await drawn();
    expect(action('run')).not.toBeNull();
    // One answer with rows needs no tabs.
    expect(all('db-result-tab')).toEqual([]);
    expect(get('db-field-result-rows')!.textContent).toBe('2 rows · 7 ms');
  });

  it('runs once, however late "Cancel" was pressed', async () => {
    server.script = () => [...answerRows().slice(0, 4), { t: 'queryEnd', timeMs: 7, cancelled: true }];
    server.holds = true;
    await openSql('insert into t values (1)');
    await click(action('run'));
    await until(() => expect(held).toHaveLength(1));
    await click(action('cancel'), 1);
    held[0]();
    await until(() => expect(action('run')).not.toBeNull());
    await click(action('run'), 2);
    await click(action('run'), 1);
    expect(pg.query).toHaveBeenCalledTimes(1);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 600);
    await click(action('run'), 1);
    clock.mockRestore();
    await until(() => expect(pg.query).toHaveBeenCalledTimes(2));
  });

  it('opens a transaction before every run while it saves only after a commit', async () => {
    server.script = answerRows;
    await openSql('update t set a = 1');
    await choose('txmode');
    // Nothing is open before something ran.
    expect([pg.transaction.mock.calls.length, get('db-foot')]).toEqual([0, null]);
    const again = () => run(() => tabs.runSql(front(), 'update t set a = 1', 0));
    await again();
    await until(() => expect(action('commit')).not.toBeNull());
    await until(() => expect(action('run')).not.toBeNull());
    await click(action('commit'));
    await until(() => expect(action('commit')).toBeNull());
    await again();
    expect(pg.transaction.mock.calls.map(([, what]) => what)).toEqual(['begin', 'commit', 'begin']);
    expect(pg.transaction.mock.invocationCallOrder[2]).toBeLessThan(pg.query.mock.invocationCallOrder[1]);
    await until(() => expect(action('run')).not.toBeNull());
    await click(get('db-more'));
    expect(action('txmode')!.getAttribute('aria-checked')).toBe('true');
    // Switched off with something open: that needs an end first.
    await click(action('txmode'));
    await run(() => store.getUi().dialog.onChoose('rollback'));
    await until(() => expect(action('rollback')).toBeNull());
    await again();
    expect(pg.transaction.mock.calls.map(([, what]) => what)).toEqual(['begin', 'commit', 'begin', 'rollback']);
  });

  it('runs nothing when the transaction could not be opened', async () => {
    await openSql('update t set a = 1');
    await choose('txmode');
    pg.transaction.mockResolvedValueOnce({ ok: false, error: 'dbFailed' } as never);
    await click(action('run'));
    await until(() => expect(get('db-field-error')).not.toBeNull());
    expect([pg.query.mock.calls.length, action('run') !== null]).toEqual([0, true]);
  });

  it('begins the transaction inside the one run that may write on a read-only connection', async () => {
    server.script = answerRows;
    server.readOnly = true;
    await openSql('update t set a = 1');
    await choose('txmode');
    await run(() => tabs.runSql(front(), 'update t set a = 1', 0));
    await until(() => expect(action('run')).not.toBeNull());
    await run(() => tabs.runSql(front(), 'update t set a = 1', 0, { readWrite: true }));
    expect(pg.transaction).not.toHaveBeenCalled();
    expect(pg.query.mock.calls.map(([, r]) => r.sql)).toEqual(['update t set a = 1', 'BEGIN;\nupdate t set a = 1']);
  });

  it('says that a connection set to read-only still writes until it connects again', async () => {
    server.script = answerRows;
    await openSql();
    await click(action('run'));
    await drawn();
    expect(get('db-field-ro-pending')).toBeNull();
    await run(() => setSaved([connection(A, { readOnly: true })]));
    expect(get('db-field-ro-pending')!.textContent).toBe('Read-only after reconnecting');
    expect(get('db-field-ro')).toBeNull();
  });

  it('puts the plus of a longer answer at its number', async () => {
    server.script = () => answerRows().map((m: any) => (m.t === 'statementEnd' ? { ...m, hasMore: true } : m));
    await openSql();
    await click(action('run'));
    await until(() => expect(get('db-field-result-rows')?.textContent).toBe('2+ rows · 7 ms'));
  });

  it('gives several answers their tabs, and "Messages" where one has no rows', async () => {
    server.script = () => [...answerRows().slice(0, 4), { t: 'statement', index: 1, start: 9, end: 17 }, { t: 'statementEnd', index: 1, command: 'DELETE', rowCount: 3, hasMore: false, timeMs: 2 }, { t: 'queryEnd', timeMs: 9, cancelled: false }];
    await openSql('select 1; delete x');
    await choose('run-script');
    await until(() => expect(all('db-result-tab')).toHaveLength(3));
    await click(all('db-result-tab')[2]);
    expect(all('db-msg').map((el) => el.querySelector('.db-msg-res')!.textContent)).toEqual(['SELECT · 2 rows · 7 ms', 'DELETE · 3 rows · 2 ms']);
  });

  it('says where the error is', async () => {
    server.script = () => [{ t: 'statement', index: 0, start: 0, end: 20 }, { t: 'statementError', index: 0, error: 'server', server: { message: 'no such column', position: 8 }, timeMs: 1 }, { t: 'queryEnd', timeMs: 1, cancelled: false }];
    await openSql('select\nx from y');
    await click(action('run'));
    await until(() => expect(get('db-result-error')?.textContent).toContain('no such column'));
    expect(get('db-result-error')!.textContent).toContain('Line 2, character 1');
  });

  it('says of a statement the user stopped that it was, as of no error', async () => {
    server.script = () => [{ t: 'statement', index: 0, start: 0, end: 20 }, { t: 'statementError', index: 0, error: 'cancelled', server: { message: 'canceling statement due to user request' }, timeMs: 1 }, { t: 'queryEnd', timeMs: 1, cancelled: true }];
    await openSql('select pg_sleep(60)');
    await click(action('run'));
    await until(() => expect(all('db-msg').map((el) => el.textContent)).toEqual(['Cancelled']));
    expect([get('db-result-error'), document.querySelector('.ui-badge--danger')]).toEqual([null, null]);
  });

  it('closes a script nobody changed without a question, and asks about a changed one and an open transaction', async () => {
    server.script = answerRows;
    const close = () => { const closing = files.closeFile(front()); return { closing, question: () => until(() => expect(store.getUi().dialog).not.toBeNull()) }; };
    const answer = async (closing: Promise<boolean>, choice: string | null) => { await run(() => store.getUi().dialog.onChoose(choice)); return closing; };
    await openSql();
    await run(async () => { expect(await close().closing).toBe(true); });
    expect([docs().length, store.getUi().dialog]).toEqual([0, null]);

    await run(() => { tabs.openSqlTab(A, 'shop', 'select 1'); });
    await run(() => files.useFileStore.setState({ documents: docs().map((d: any) => ({ ...d, text: 'select 2' })) }));
    let one = close();
    await one.question();
    expect(store.getUi().dialog.title).toBe('Close the SQL script?');
    expect([await answer(one.closing, null), docs().length]).toEqual([false, 1]);

    await run(() => files.useFileStore.setState({ documents: docs().map((d: any) => ({ ...d, text: 'select 1' })) }));
    await click(action('run'));
    await drawn();
    setTx(Object.values(client.useDbStore.getState().tabSessions)[0] as string, 'open');
    one = close();
    await one.question();
    expect(store.getUi().dialog.title).toBe('A transaction is open');
    expect([await answer(one.closing, null), docs().length]).toEqual([false, 1]);
  });

  it('says in the foot that a transaction is open, with its two ends', async () => {
    server.script = answerRows;
    await openSql();
    await click(action('run'));
    await drawn();
    const id = Object.keys(client.useDbStore.getState().tabSessions)[0];
    const session = client.useDbStore.getState().tabSessions[id];
    const tx = (state: string) => run(() => emit('db:session', { ...client.useDbStore.getState().sessions[session], tx: state }));
    expect(action('commit')).toBeNull();
    await tx('open');
    expect([get('db-field-tx')!.textContent!.startsWith('Transaction open'), action('rollback')!.textContent, action('commit')!.textContent]).toEqual([true, 'Roll back', 'Commit changes']);
    await click(action('commit'));
    expect(pg.transaction).toHaveBeenCalledWith(session, 'commit');
    await tx('failed');
    expect([get('db-field-tx')!.textContent!.startsWith('Transaction failed'), action('commit')]).toEqual([true, null]);
  });

  it('shows the history on the right, with its switches behind "..."', async () => {
    await openSql();
    await choose('history');
    await until(() => expect(all('db-history-item')).toHaveLength(1));
    expect(get('db-history-item')!.textContent).toContain('just now · 3 rows · 3 ms');
    expect(get('db-history-star')!.getAttribute('aria-pressed')).toBe('true');
    expect(await axeViolations(get('db-field-history')!)).toEqual([]);
    await click(get('right-panel-more'));
    expect(['history-starred', 'history-enabled'].map((id) => action(id)!.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    // Only the starred one is there, which clearing keeps.
    expect(action('history-clear')!.getAttribute('aria-disabled') ?? String(action('history-clear')!.disabled)).toBe('true');
  });
});
