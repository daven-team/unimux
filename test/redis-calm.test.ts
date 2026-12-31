// @vitest-environment jsdom
// A Redis tab as it is used: one head, the keys once, a value beside them with its rare things in "...", and what is typed while
// the connection is away.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';
import { loadInOrder } from './helpers/load';

const ID = '00000000-0000-4000-8000-000000000001';
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let Page: any; let store: any; let files: any; let right: any; let client: any; let db: any; let m: Mounted; let n = 0;
/** The server: what is in it, and what was written. */
let keys: any[]; let fields: number; let writes: any[]; let counted: any[]; let cursor: string;
const ok = (value: unknown) => ({ ok: true, value });
const blob = (data: string) => ({ data, bytes: data.length, truncated: false });

beforeAll(async () => {
  const redis = {
    scan: async (_: string, req: any) => ok({ keys: keys.filter((k) => (!req.match || k.key.includes(req.match.replaceAll('*', ''))) && (!req.type || k.type === req.type)), cursor }),
    databases: async () => ok({ count: 16, current: 0, dbs: [{ index: 0, keys: keys.length, expires: 0, avgTtlMs: 0 }] }),
    keyInfo: async (_: string, names: string[]) => ok(names.map((name) => keys.find((k) => k.key === name) ?? null)),
    read: async (_: string, req: any) => ok(req.type === 'string' ? { type: 'string', value: blob('{"a":1}') }
      : req.type === 'list' ? { type: 'list', items: [blob('a')], length: 1 } : req.type === 'set' ? { type: 'set', members: ['a'], cursor: '0' }
      : req.type === 'zset' ? { type: 'zset', entries: [{ member: 'a', score: '1' }], cursor: '0' }
      : { type: 'hash', entries: Array.from({ length: fields }, (_x, i) => ({ field: `f${i}`, value: blob(`v${i}`) })), cursor: '0' }),
    write: async (_: string, w: any) => { writes.push(w); if (w.op === 'delete') keys = keys.filter((k) => !w.keys.includes(k.key)); return ok({ changed: w.op === 'delete' ? w.keys.length : 1 }); },
    countPattern: async (...args: unknown[]) => { counted.push(['count', ...args.slice(1)]); return ok({ token: 'T', count: 3, complete: true }); },
    deletePattern: async (_: string, token: string) => { counted.push(['delete', token]); return ok({ deleted: 3, more: false, cancelled: false }); },
    select: async () => ok(null),
    info: async () => ok([]), slowlog: async () => ok([]), clients: async () => ok([]),
  };
  const mc: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, clipboardWrite: vi.fn(), db: { redis, connect: async () => ({ ok: true, sessionId: 's' }), disconnect: async () => undefined } };
  vi.stubGlobal('mc', new Proxy(mc, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  h = (await import('react')).createElement;
  const { RedisTabView } = await load('components/redis/RedisTabView');
  await loadInOrder((name) => load(`components/redis/${name}`), ['RedisKeyBrowser', 'RedisConsole', 'RedisPubSub', 'RedisServer']);
  const { ContextMenuHost } = await load('ui/ContextMenu');
  [store, files, right, client, db] = await loadInOrder(load, ['store', 'files', 'shell/rightPanelStore', 'redis/redisClient', 'db/dbClient']);
  const { RightPanel } = await load('shell/RightPanel');
  Page = () => h('div', null, h(ContextMenuHost), h('div', { 'data-under-panel': '' }, h(RedisTabView)), h(RightPanel));
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, settings: { ...st.s.settings, language: 'pl' }, dbConnections: [{ id: ID, kind: 'redis', name: 'cache', host: 'h', port: 6379, user: '', dbIndex: 0, tls: 'disable', ssh: null, readOnly: false, createdAt: 1, updatedAt: 1 }] } }));
}, 120_000);

const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: Element, init: MouseEventInit = {}) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })); });
const until = async (check: () => unknown) => {
  for (let i = 0; i < 200 && !check(); i++) await act(() => new Promise<void>((done) => { setTimeout(done, 10); }));
  expect(check()).toBeTruthy();
};
const names = () => all('redis-row-name').map((e) => e.textContent);
const row = (name: string) => get(`redis-key-${name}`)!;
const item = (id: string) => document.querySelector<HTMLElement>(`[role^="menuitem"][data-action="${id}"]`);
const choose = async (more: string, id: string) => { await click(get(more)!); await until(() => item(id)); await click(item(id)!); };
const session = (over: object = {}) => act(async () => { client.useRedisStore.setState({ sessions: { s: { id: 's', kind: 'redis', connectionId: ID, database: '0', state: 'connected', readOnly: false, ...over } } }); });
const open = async (over: object = {}, view = 'keys') => {
  const id = `t${++n}`;
  await act(async () => {
    client.useRedisStore.setState({ tabSessions: { [id]: 's' }, tabErrors: {}, prompts: {} });
    files.useFileStore.setState({ documents: [{ id, name: 'cache', projectId: '', redis: { kind: 'redis', view, connectionId: ID, db: 0, uid: id } }], activeFileId: id });
    right.useRightPanel.setState({ available: 1400, tab: null });
  });
  await session(over);
  m = await mount(h(Page));
  if (view === 'keys') await until(() => get('redis-loaded')?.textContent?.match(/klucz|^$/) && !get('redis-loaded')!.textContent!.startsWith('Wczyt'));
  return id;
};

beforeEach(() => {
  keys = [['cfg', 'string', null], ['user:1', 'hash', 300_000], ['user:2', 'hash', null], ['user:3', 'hash', null]].map(([key, type, ttlMs]) => ({ key, type, ttlMs, length: 2, memory: 109 }));
  fields = 2; writes = []; counted = []; cursor = '0';
});
afterEach(async () => { await act(async () => { store.setUi({ dialog: null }); }); await m.unmount(); document.body.innerHTML = ''; });

describe('the keys', () => {
  it('stand once: folders with their number, keys with their type and size, one head and the number of all below', async () => {
    await open();
    expect(names()).toEqual(['user', 'cfg']);
    expect([get('redis-folder-user:')!.getAttribute('aria-expanded'), get('redis-folder-user:')!.textContent]).toEqual(['false', 'user3']);
    expect([get('redis-row-type')!.textContent, row('cfg').textContent]).toEqual(['string', 'cfgstring109 B']);
    expect(get('redis-loaded')!.textContent).toBe('4 klucze');
    expect(get('redis-head')!.querySelector('h2')!.textContent).toBe('cachedb0');
    for (const gone of ['redis-db-select', 'redis-type-select', 'redis-row-check', 'redis-pattern-delete', 'redis-chip']) expect(get(gone), gone).toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('are a flat list while a search is on, and a tree again without it', async () => {
    await open();
    await typeInto(get('redis-search') as HTMLInputElement, 'user');
    expect(names()).toEqual(['user', 'cfg']);
    await press(get('redis-search')!, 'Enter');
    await until(() => names().length === 3);
    expect(names()).toEqual(['user:1', 'user:2', 'user:3']);
    await press(get('redis-search')!, 'Escape');
    await until(() => names().length === 2);
    expect(names()).toEqual(['user', 'cfg']);
  });

  it('say that nothing matches, and one button shows all again', async () => {
    await open();
    await typeInto(get('redis-search') as HTMLInputElement, 'zzz');
    await press(get('redis-search')!, 'Enter');
    await until(() => get('redis-empty'));
    await click(get('redis-empty')!.querySelector('button')!);
    await until(() => names().length === 2);
    expect(get('redis-search')).toHaveProperty('value', '');
  });

  it('of one type are chosen in the menu, and the foot says so', async () => {
    await open();
    await click(get('redis-more')!);
    await until(() => item('redis-type'));
    await click(item('redis-type')!);
    await until(() => item('redis-type-string'));
    await click(item('redis-type-string')!);
    await until(() => names().length === 1);
    expect(get('redis-type-shown')!.textContent).toBe('string');
    await click(get('redis-type-shown')!);
    await until(() => names().length === 2);
  });

  it('are chosen with Ctrl and Shift and deleted together after a question with their number; the keyboard stays there', async () => {
    await open();
    await click(get('redis-folder-user:')!);
    await click(row('user:1'), { ctrlKey: true });
    await click(row('user:2'), { shiftKey: true });
    expect(get('redis-foot')!.textContent).toContain('Zaznaczono: 2');
    expect(right.useRightPanel.getState().details).toEqual({});
    const list = get('redis-keys-list')!;
    list.focus();
    await press(list, 'Delete');
    await until(() => store.getUi().dialog);
    expect(store.getUi().dialog.body).toContain('2');
    expect(writes).toEqual([]);
    await act(async () => { store.getUi().dialog.onChoose('delete'); });
    await until(() => names().length === 3);
    expect(writes).toEqual([{ op: 'delete', keys: ['user:1', 'user:2'] }]);
    const at = document.getElementById(list.getAttribute('aria-activedescendant')!)!;
    expect(at.dataset.testid).toBe('redis-key-user:3');
  });

  it('are chosen with Space one by one: the arrows between them let nothing go and open nothing', async () => {
    await open();
    await click(get('redis-folder-user:')!);
    const list = get('redis-keys-list')!;
    const at = () => document.getElementById(list.getAttribute('aria-activedescendant')!)?.dataset.testid;
    list.focus();
    while (at() !== 'redis-key-user:1') await press(list, at() === 'redis-folder-user:' ? 'ArrowDown' : 'ArrowUp');
    await press(list, ' ');
    await press(list, 'ArrowDown');
    await press(list, 'ArrowDown');
    expect(get('redis-foot')!.textContent).toContain('Zaznaczono: 1');
    await press(list, ' ');
    expect(get('redis-foot')!.textContent).toContain('Zaznaczono: 2');
    expect(['user:1', 'user:2', 'user:3'].map((name) => row(name).getAttribute('aria-selected'))).toEqual(['true', 'false', 'true']);
    await press(list, 'Escape');
    expect(get('redis-foot')!.textContent).not.toContain('Zaznaczono');
  });

  it('go by a pattern only after a count, with its token and a second press', async () => {
    await open();
    await choose('redis-more', 'redis-pattern-delete');
    await until(() => get('redis-pattern-input'));
    await typeInto(get('redis-pattern-input') as HTMLInputElement, 'user:*');
    await click(get('redis-pattern-run')!);
    await until(() => get('redis-pattern-run')!.textContent!.includes('3'));
    expect(counted).toEqual([['count', 'user:*', undefined]]);
    await click(get('redis-pattern-run')!);
    await until(() => !get('redis-pattern-run'));
    expect(counted.at(-1)).toEqual(['delete', 'T']);
  });

  it('tell the tree on the left how many are left', async () => {
    const key = JSON.stringify(['redisDbs', ID]);
    await act(async () => { db.useDbStore.setState({ loads: { [key]: { status: 'ready', value: { count: 16, current: 0, dbs: [] } } } }); });
    const id = await open();
    const { keyGone } = await load('components/redis/RedisKeyBrowser');
    await act(async () => { keys = keys.slice(1); keyGone(id, 'cfg'); });
    await until(() => db.useDbStore.getState().loads[key].value.dbs[0]?.keys === 3);
  });
});

describe('a value', () => {
  const show = async (name: string) => {
    if (name.startsWith('user:')) await click(get('redis-folder-user:')!);
    await click(row(name));
    await until(() => get('right-panel-title'));
  };

  it('is a detail with "Większy", its type after the name and when it expires as a button', async () => {
    await open();
    await show('user:1');
    await until(() => get('redis-item-1'));
    expect([get('right-panel-title')!.textContent, document.querySelector('.right-panel__remark')!.textContent]).toEqual(['user:1', 'hash']);
    expect(get('right-panel-grow')).not.toBeNull();
    expect(get('redis-ttl-btn')!.textContent).toBe('Wygasa za 5m');
    await click(row('user:2'));
    await until(() => get('redis-ttl-btn')!.textContent === 'Bez wygaśnięcia');
    await click(get('redis-ttl-btn')!);
    await until(() => get('redis-ttl-input'));
    await typeInto(get('redis-ttl-input') as HTMLInputElement, '2h');
    await click(get('redis-ttl-save')!);
    await until(() => writes.length);
    expect(writes).toEqual([{ op: 'expire', key: 'user:2', ttlMs: 7_200_000 }]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('has a search from 20 fields on', async () => {
    await open();
    await show('user:1');
    await until(() => get('redis-item-1'));
    expect(get('redis-item-search')).toBeNull();
    keys = keys.map((k) => (k.key === 'user:2' ? { ...k, length: 20 } : k));
    fields = 20;
    const { refreshKey } = await load('components/redis/RedisKeyBrowser');
    await act(async () => { await refreshKey(`t${n}`, 'user:2'); });
    await click(row('user:2'));
    await until(() => get('redis-item-search'));
  });

  it('is deleted from its "..." after a question', async () => {
    await open();
    await show('cfg');
    await choose('right-panel-more', 'redis-delete-key');
    await until(() => store.getUi().dialog);
    expect(writes).toEqual([]);
    await act(async () => { store.getUi().dialog.onChoose('delete'); });
    await until(() => !get('right-panel-title'));
    expect(writes).toEqual([{ op: 'delete', keys: ['cfg'] }]);
  });

  it('keeps what was typed while the connection is away, and says so', async () => {
    await open();
    await show('user:1');
    await until(() => get('redis-item-0'));
    await click(get('redis-item-0')!);
    await until(() => get('redis-value-text'));
    await typeInto(get('redis-value-text') as HTMLInputElement, 'typed');
    expect(get('redis-save')).toHaveProperty('disabled', false);
    await session({ state: 'connecting', reconnecting: 1 });
    expect(get('redis-reconnecting')!.textContent).toBe('Łączę ponownie, zmiany są zachowane');
    expect([get('redis-save'), get('redis-value-text'), get('redis-new-key')].map((e: any) => (e.tagName === 'TEXTAREA' ? e.value : e.disabled))).toEqual([true, 'typed', true]);
    await session();
    expect(get('redis-reconnecting')).toBeNull();
    await click(get('redis-save')!);
    await until(() => writes.length);
    expect(writes[0]).toMatchObject({ op: 'hset', field: 'f0', value: 'typed' });
  });

  it('says only that it connects again when nothing was typed', async () => {
    await open();
    await session({ state: 'connecting', reconnecting: 1 });
    expect(get('redis-reconnecting')!.textContent).toBe('Łączę ponownie…');
  });

  it('keeps a new item that is half typed when another row is looked at; the cross drops it', async () => {
    for (const [name, field] of [['user:1', 'redis-add-first'], ['alist', 'redis-push-input'], ['aset', 'redis-add-member'], ['azset', 'redis-add-first']]) {
      if (name !== 'user:1') keys = [{ key: name, type: name.slice(1), ttlMs: null, length: 1, memory: 9 }];
      await open();
      const { redisDraftCount } = await load('redis/redisDrafts');
      await show(name);
      await until(() => get('redis-item-0'));
      await click(get('redis-add')!);
      await until(() => get(field));
      await typeInto(get(field) as HTMLInputElement, 'half');
      await click(get('redis-item-0')!);
      expect([get(field), redisDraftCount(`t${n}`)], name).toEqual([null, 1]);
      await click(get('redis-editor')!.querySelector('[aria-label="Zamknij"]')!);
      await click(get('redis-add')!);
      expect((get(field) as HTMLInputElement).value, name).toBe('half');
      await click(get('redis-editor')!.querySelector('[aria-label="Zamknij"]')!);
      expect([get(field), redisDraftCount(`t${n}`)], name).toEqual([null, 0]);
      await m.unmount();
    }
    await open();
  });

  it('of a read-only connection has nothing that writes', async () => {
    await open({ readOnly: true });
    await show('user:1');
    await until(() => get('redis-item-0'));
    await click(get('redis-item-0')!);
    await until(() => get('redis-value-text'));
    for (const id of ['redis-new-key', 'redis-add', 'redis-save']) expect(get(id), id).toBeNull();
    expect([get('redis-ro')!.textContent, (get('redis-value-text') as HTMLTextAreaElement).readOnly]).toEqual(['Tylko odczyt', true]);
    await click(get('right-panel-more')!);
    await until(() => item('copy-name'));
    for (const id of ['redis-rename', 'redis-delete-key']) expect(item(id), id).toBeNull();
  });

  it('of text shows JSON laid out, and its other views are in "..."', async () => {
    await open();
    await show('cfg');
    await until(() => get('redis-string-text'));
    expect([get('redis-string')!.dataset.mode, (get('redis-string-text') as HTMLTextAreaElement).value]).toEqual(['json', '{\n  "a": 1\n}']);
    expect(get('redis-save')).toBeNull();
    await choose('right-panel-more', 'redis-mode-hex');
    expect(get('redis-string')!.dataset.mode).toBe('hex');
  });
});

describe('the other views', () => {
  it('have the same head, and its "..." leads to them', async () => {
    const id = await open({}, 'console');
    await until(() => get('redis-console-line'));
    expect(all('redis-view-btn').map((e) => [e.textContent, e.getAttribute('aria-checked')])).toEqual([['Klucze', 'false'], ['Konsola', 'true']]);
    await choose('redis-more', 'redis-info');
    await until(() => get('redis-server'));
    expect(get('redis-head')!.querySelector('h2')!.textContent).toBe('cacheSerwer');
    expect(files.useFileStore.getState().activeFileId).not.toBe(id);
  });

  it('open the console of the DB that is on the screen, not of another one', async () => {
    await open();
    await act(async () => { client.openRedisTab(ID, 'console', 0); client.openRedisTab(ID, 'console', 3); });
    const at = () => { const st = files.useFileStore.getState(); const d = st.documents.find((x: any) => x.id === st.activeFileId); return [d.redis.view, d.redis.db, d.relativePath]; };
    expect(at()).toEqual(['console', 3, 'cache · Konsola · db3']);
    await act(async () => { client.openRedisTab(ID, 'console', 0); });
    expect(at()).toEqual(['console', 0, 'cache · Konsola · db0']);
    expect(files.useFileStore.getState().documents.filter((d: any) => d.redis.view === 'console')).toHaveLength(2);
    // Pub/Sub and the server are of the connection.
    await act(async () => { client.openRedisTab(ID, 'pubsub', 0); client.openRedisTab(ID, 'pubsub', 3); });
    expect(files.useFileStore.getState().documents.filter((d: any) => d.redis.view === 'pubsub')).toHaveLength(1);
  });

  it('lead from both refusals of the console to Pub/Sub', async () => {
    for (const command of ['SUBSCRIBE a', 'BLPOP a 0']) {
      await open({}, 'console');
      await until(() => get('redis-console-line'));
      await typeInto(get('redis-console-line') as HTMLInputElement, command);
      await press(get('redis-console-line')!, 'Enter');
      const button = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Otwórz Pub/Sub');
      await until(button);
      expect(document.body.textContent).not.toContain('zakład');
      await click(button()!);
      expect(files.useFileStore.getState().documents.some((d: any) => d.redis.view === 'pubsub'), command).toBe(true);
      await m.unmount();
    }
    await open();
  });
});
