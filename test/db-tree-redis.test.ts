// The Redis part of the database tree: it ends at the DBs, the keys of one are in the work.
import { describe, expect, it } from 'vitest';
import type { DbConnection } from '../src/shared/db';
import { buildDbTree, loadKey, nodeKey, type DbLoad } from '../src/shared/dbTree';

const ID = '00000000-0000-4000-8000-000000000001';
const redis = { id: ID, kind: 'redis', name: 'cache', host: 'h', port: 6379, user: '', dbIndex: 0, tls: 'disable', ssh: null, readOnly: false, createdAt: 1, updatedAt: 1 } as DbConnection;
const tree = (open: string[], loads: Record<string, DbLoad>, filter = '') =>
  buildDbTree({ connections: [redis], open: new Set([nodeKey.connection(ID), ...open]), loads, filter, live: () => true });

describe('Redis in the database tree', () => {
  it('asks for the DB list first', () => {
    const { needed } = tree([], {});
    expect(needed).toEqual([{ kind: 'redisDbs', key: loadKey.redisDbs(ID), connectionId: ID }]);
  });

  const loads = (dbs: Array<[number, number]>): Record<string, DbLoad> => ({ [loadKey.redisDbs(ID)]: { status: 'ready', value: { count: 6, current: 0, dbs: dbs.map(([index, keys]) => ({ index, keys, expires: 0, avgTtlMs: 0 })) } } });
  const dbs = (rows: ReturnType<typeof tree>['rows']) => rows.flatMap((r) => (r.type === 'redisDb' ? [[r.db, r.keys]] : []));

  it('ends at the DBs that hold keys and the one of the connection, and loads no keys', () => {
    const { rows, needed } = tree([], loads([[2, 7]]));
    expect(dbs(rows)).toEqual([[0, 0], [2, 7]]);
    expect(rows.map((r) => r.type)).toEqual(['connection', 'redisDb', 'redisDb']);
    expect(rows.some((r) => r.type === 'redisDb' && 'expanded' in r)).toBe(false);
    expect(needed).toEqual([]);
  });

  it('shows the empty DBs when they are asked for, in the menu or by name', () => {
    expect(dbs(tree([nodeKey.system(ID)], loads([[2, 7]])).rows)).toEqual([[0, 0], [1, 0], [2, 7], [3, 0], [4, 0], [5, 0]]);
    expect(dbs(tree([], loads([[2, 7]]), 'db4').rows)).toEqual([[4, 0]]);
    expect(tree([], loads([]), 'nothing').rows.map((r) => r.type === 'status' && r.unmatched)).toEqual([true]);
  });

  it('shows every DB without a number when the server keeps the counts to itself', () => {
    const unknown = { [loadKey.redisDbs(ID)]: { status: 'ready', value: { count: 3, current: 0, dbs: null } } } as Record<string, DbLoad>;
    expect(dbs(tree([], unknown).rows)).toEqual([[0, null], [1, null], [2, null]]);
  });

  it('reads what 1.2.8 remembered of open DBs and folders without showing it', () => {
    const old = [JSON.stringify(['rd', ID, 2]), JSON.stringify(['rf', ID, 0, 'user:'])];
    expect(dbs(tree(old, loads([[2, 7]])).rows)).toEqual([[0, 0], [2, 7]]);
  });
});
