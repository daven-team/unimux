// A statement that ran is in the list the History panel reads after it: the panel is told once the record is kept.
import { beforeAll, expect, it, vi } from 'vitest';

let onMessage: (m: unknown) => void = () => undefined;
vi.mock('../src/renderer/src/files', () => ({
  activateFile: vi.fn(), editFile: vi.fn(), setDbTabHooks: vi.fn(),
  useFileStore: { getState: () => ({ documents: [{ id: 'sql-1', text: '', db: { kind: 'sql', connectionId: 'c1' } }] }), subscribe: vi.fn() },
}));
vi.mock('../src/renderer/src/store', () => ({ askChoice: vi.fn(), getS: () => ({ dbConnections: [{ id: 'c1', engine: 'sqlite' }] }), setUi: vi.fn(), useStore: { subscribe: vi.fn(), getState: vi.fn() } }));
vi.mock('../src/renderer/src/closeGuard', () => ({ detachedWork: vi.fn(), setDatabaseQuitWork: vi.fn() }));
vi.mock('../src/renderer/src/shell/railView', () => ({ leaveMainViews: vi.fn() }));
vi.mock('../src/renderer/src/windowRole', () => ({ detachedId: null, detachedWindowOf: vi.fn() }));
vi.mock('../src/renderer/src/redis/redisDrafts', () => ({ confirmCloseRedis: vi.fn(), redisDraftTotal: () => 0, redisQuitLine: vi.fn(), redisQuitText: vi.fn(), useRedisDrafts: { subscribe: vi.fn() } }));
vi.mock('../src/renderer/src/db/dbClient', () => ({
  connectTab: async () => ({ ok: true, sessionId: 's1' }),
  useDbStore: { getState: () => ({ sessions: {} }), subscribe: vi.fn() },
  onQuery: (_id: string, fn: (m: unknown) => void) => { onMessage = fn; return () => undefined; },
  dbErrorMessage: String, resultError: String, adoptTabSession: vi.fn(), disconnectConnection: vi.fn(), ensureShared: vi.fn(),
  exportTabSession: vi.fn(), forgetTabSession: vi.fn(), initDb: vi.fn(), liveSessionsOf: () => [], releaseTab: vi.fn(),
}));

// Not a literal: the renderer stays out of the node typecheck project.
const path = '../src/renderer/src/db/tabs';
let tabs: any;
const kept: string[] = [];
let keep: () => void = () => undefined;
beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
  const record = (_id: string, records: { sql: string }[]) => new Promise<void>((done) => { keep = () => { kept.push(...records.map((r) => r.sql)); done(); }; });
  vi.stubGlobal('window', { mc: { platform: 'win32', on: () => () => undefined, db: { history: { record }, pg: { query: async () => ({ ok: true }) } } }, addEventListener: vi.fn(), setTimeout, clearTimeout });
  tabs = await import(/* @vite-ignore */ path);
});

it('tells the panel about a run only when the statement is in the list', async () => {
  const seen: string[][] = [];
  tabs.onHistoryChanged(() => seen.push([...kept]));
  await tabs.runSql('sql-1', 'SELECT 1', 0);
  onMessage({ t: 'statement', index: 0, start: 0, end: 8 });
  onMessage({ t: 'statementEnd', index: 0, command: 'SELECT', rowCount: 1, hasMore: false, timeMs: 1 });
  onMessage({ t: 'queryEnd', timeMs: 1, cancelled: false });
  await new Promise((done) => setTimeout(done, 5));
  expect(seen).toEqual([]);
  keep();
  await new Promise((done) => setTimeout(done, 5));
  expect(seen).toEqual([['SELECT 1']]);
});
