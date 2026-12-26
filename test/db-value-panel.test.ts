// @vitest-environment jsdom
// The value of a cell in the right panel over the real table and SQL views: what was typed is never lost in silence, whatever
// happens to its row, its session or its result in the meantime.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, typeInto, type Mounted } from './helpers/dom';

const grid = vi.hoisted(() => ({ props: null as any }));
vi.mock('../src/renderer/src/components/db/DbGrid', () => ({ DbGrid: (props: unknown) => { grid.props = props; return null; } }));
vi.mock('../src/renderer/src/components/db/SqlEditor', () => ({ SqlEditor: () => null }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const cellValue = vi.fn();
const copied = vi.fn();
let h: any; let store: any; let files: any; let right: any; let tabs: any; let sessions: any; let staging: any; let View: any; let RightPanel: any; let MenuHost: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined),
    clipboardWrite: copied, db: { pg: { cellValue, fetchMore: () => new Promise(() => undefined) }, history: { list: async () => ({ entries: [] }) } },
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  files = await load('files');
  right = await load('shell/rightPanelStore');
  tabs = await load('db/tabs');
  sessions = await load('db/dbClient');
  staging = await import('../src/shared/dbTabs');
  View = (await load('components/db/DbTabView')).DbTabView;
  ({ RightPanel } = await load('shell/RightPanel'));
  MenuHost = (await load('ui/ContextMenu')).ContextMenuHost;
}, 120000);

const run = (change: () => unknown) => act(async () => { await change(); });
const session = (id: string) => sessions.useDbStore.setState({ sessions: { [id]: { id, connectionId: 'c', state: 'connected' } }, shared: Object.fromEntries(Object.keys(sessions.useDbStore.getState().shared).map((key) => [key, id])) });
const text = () => document.querySelector<HTMLTextAreaElement>('.db-value textarea');
const button = (action: string) => document.querySelector<HTMLElement>(`[data-action="${action}"]`)!;
/** An item of "..." in the head of the panel. */
const choose = async (action: string) => {
  await run(() => document.querySelector<HTMLElement>('[data-testid="right-panel-more"]')!.click());
  await run(() => button(action).click());
};
const panel = () => document.querySelector('[data-testid="db-value"]')?.textContent ?? null;
const detail = () => right.frameNow().view.detail?.title ?? null;
const staged = () => tabs.stagedOf('t');
const LONG = { t: 'aaa', full: 5000 };
const column = (name: string) => ({ name, typeName: 'text', kind: 'text' });

async function openTab(db: object, state: object): Promise<void> {
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, dbConnections: [{ id: 'c', name: 'local', kind: 'postgres', host: 'h', port: 5432, user: 'u', database: 'd' }], settings: { ...st.s.settings, language: 'en', appMode: 'cli' } } }));
  files.useFileStore.setState({ documents: [{ id: 't', projectId: '', name: 'items', relativePath: 'items', text: '', savedText: '', status: 'ready', db }, { id: 'other', projectId: '', name: 'b', relativePath: 'b', text: '', savedText: '', status: 'ready' }], activeFileId: 't' });
  tabs.useDbTabs.setState({ t: state }, true);
  sessions.useDbStore.setState({ shared: { 'c\nd': 's1' } });
  right.useRightPanel.setState({ tab: null, details: {}, hidden: null, available: 1400, last: 'right' });
  mounted = await mount(h('div', null, h(View), h(RightPanel), h(MenuHost)));
}
afterEach(async () => {
  await run(() => files.useFileStore.setState({ documents: [], activeFileId: null }));
  await mounted?.unmount();
  mounted = null;
  cellValue.mockReset(); copied.mockClear();
});

describe('a value of a table', () => {
  beforeEach(async () => {
    await openTab({ kind: 'table', connectionId: 'c', database: 'd', schema: 'public', table: 'items', objectKind: 'table' }, {
      kind: 'table', sessionId: 's1', info: { columns: [column('id'), column('body')], editKey: ['id'], rowEstimate: 1 }, columns: [column('id'), column('body')], rows: [['1', LONG], ['2', 'short']],
      offset: 0, pageSize: 100, sort: [], filter: '', hasMore: false, loading: false, saving: false, timeMs: 1, error: null, notice: null, conflict: null, loads: 1,
    });
  });
  const show = async (row: number) => {
    await run(() => grid.props.onOpenValue(row, 1));
    await vi.waitFor(() => expect(document.querySelector('[data-testid="db-value"]')).not.toBeNull());
  };

  it('keeps a text typed into a new row that was saved in the meantime, and says why it was not taken', async () => {
    await run(() => tabs.setStaged('t', staging.addInsert(staged(), 'new', { body: 'first' })));
    await show(2);
    expect(text()!.value).toBe('first');
    await typeInto(text()!, 'typed after');
    await run(() => tabs.setStaged('t', staging.withoutSent(staged(), staged())));
    await run(() => button('viewer-apply').click());
    expect([detail(), text()!.value]).toEqual(['body', 'typed after']);
    expect(panel()).toContain('This row is no longer among the changes');
    await choose('viewer-copy');
    expect(copied).toHaveBeenCalledWith('typed after');
  });

  it('keeps it too while the changes are being saved, and where its row is to be deleted', async () => {
    await show(1);
    await typeInto(text()!, 'typed');
    await run(() => tabs.useDbTabs.setState((st: any) => ({ t: { ...st.t, saving: true } })));
    await run(() => button('viewer-apply').click());
    expect([detail(), staged().updates]).toEqual(['body', []]);
    expect(panel()).toContain('The changes are being saved');
    await run(() => tabs.useDbTabs.setState((st: any) => ({ t: { ...st.t, saving: false } })));
    await run(() => tabs.setStaged('t', staging.toggleDeletes(staged(), [{ key: { id: '2' } }])));
    await run(() => button('viewer-apply').click());
    expect([detail(), staged().updates]).toEqual(['body', []]);
    await run(() => tabs.setStaged('t', staging.toggleDeletes(staged(), [{ key: { id: '2' } }])));
    await run(() => button('viewer-apply').click());
    expect([detail(), staged().updates[0].set]).toEqual([null, { body: 'typed' }]);
  });

  it('stages the first text again once another one was saved over it', async () => {
    await show(1);
    await typeInto(text()!, 'x');
    // Saved from the table while the panel was open.
    await run(() => tabs.useDbTabs.setState((st: any) => ({ t: { ...st.t, rows: [['1', LONG], ['2', 'saved']] } })));
    await run(() => button('viewer-apply').click());
    expect(staged().updates[0]).toMatchObject({ set: { body: 'x' }, original: { body: 'saved' } });
  });

  it('shows what was typed into a long value also when its session is gone', async () => {
    cellValue.mockResolvedValue({ ok: true, value: 'the whole text' });
    session('s1');
    await show(0);
    await vi.waitFor(() => expect(text()?.value).toBe('the whole text'));
    await typeInto(text()!, 'my long text');
    await run(() => files.useFileStore.setState({ activeFileId: 'other' }));
    expect(text()).toBeNull();
    cellValue.mockResolvedValue({ ok: false, error: 'notConnected' });
    await run(() => files.useFileStore.setState({ activeFileId: 't' }));
    await vi.waitFor(() => expect(text()?.value).toBe('my long text'));
    await run(() => button('viewer-apply').click());
    expect(staged().updates[0].set).toEqual({ body: 'my long text' });
  });

  it('reads a long value again after an error, over the session of then', async () => {
    cellValue.mockResolvedValue({ ok: false, error: 'notConnected' });
    session('s1');
    await show(0);
    await vi.waitFor(() => expect(button('viewer-retry')).not.toBeNull());
    expect(text()).toBeNull();
    session('s2');
    cellValue.mockResolvedValue({ ok: true, value: 'the whole text' });
    await run(() => button('viewer-retry').click());
    await vi.waitFor(() => expect(text()?.value).toBe('the whole text'));
    expect(cellValue.mock.calls.map(([id]) => id)).toEqual(['s1', 's2']);
    expect(button('viewer-retry')).toBeNull();
  });
});

describe('a value of an SQL result', () => {
  const result = { index: 0, start: 0, end: 8, columns: [column('body')], rows: [['x']], command: 'SELECT', rowCount: 1, hasMore: true, closed: false, timeMs: 1, error: null };
  beforeEach(async () => {
    await openTab({ kind: 'sql', connectionId: 'c', database: 'd', uid: 'u' }, {
      kind: 'sql', sessionId: 's1', connecting: false, running: false, queryId: 'q1', runText: 'select 1', runOffset: 0, results: [result], notices: [], shown: 0, timeMs: 1, cancelled: false, error: null,
    });
    await run(() => grid.props.onOpenValue(0, 0));
  });

  it('stays while more rows of the same run come', async () => {
    expect(detail()).toBe('body');
    await run(() => { void tabs.loadMore('t', 0); });
    expect([tabs.useDbTabs.getState().t.results[0].loadingMore, detail()]).toEqual([true, 'body']);
  });

  it('goes with a new run, also with the same number of results', async () => {
    await run(() => tabs.useDbTabs.setState((st: any) => ({ t: { ...st.t, queryId: 'q2', results: [{ ...result }] } })));
    expect(detail()).toBeNull();
  });
});
