// 1.2.8: what the MCP `databases query` runs without asking (src-tauri/crates/unimux-app/src/mcp_app/db_query.rs
// `only_reads`) must stay what a read-only connection runs in the app. test/golden/db-readonly.jsonl is read here through the
// TypeScript rules of src/shared (dbSql.ts, dbMysql.ts, dbSqlite.ts, dbRedis.ts) and by the Rust test
// `readonly_fixture_matches_ts` through their Rust ports: a change on one side only fails one of them.
import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { mysqlReadOnlyAllows } from '../src/shared/dbMysql';
import { classifyRedisCommand, parseRedisCommandLine, REDIS_READ_COMMANDS, REDIS_READ_ONLY_REFUSED } from '../src/shared/dbRedis';
import { readOnlyAllows, splitSql, type SqlDialect } from '../src/shared/dbSql';
import { sqliteReadOnlyAllows } from '../src/shared/dbSqlite';

interface Vector { dialect: SqlDialect | 'redis'; text: string; readOnly: boolean }

const vectors: Vector[] = readFileSync('test/golden/db-readonly.jsonl', 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Vector);

const ALLOWS: Record<SqlDialect, (sql: string) => boolean> = { postgres: readOnlyAllows, mysql: mysqlReadOnlyAllows, sqlite: sqliteReadOnlyAllows };

/** Every statement of the script passes the read-only check of its dialect; an empty script does not. */
function sqlOnlyReads(text: string, dialect: SqlDialect): boolean {
  const spans = splitSql(text, dialect);
  return spans.length > 0 && spans.every((s) => ALLOWS[dialect](s.text));
}

/** A known read that is neither dangerous nor refused in the console or on a read-only connection. */
function redisOnlyReads(text: string): boolean {
  const parsed = parseRedisCommandLine(text);
  if (!parsed.ok) return false;
  const c = classifyRedisCommand(parsed.argv);
  const first = c.name.split(' ')[0];
  return !c.dangerous && !c.refused && !REDIS_READ_ONLY_REFUSED.has(c.name) && !REDIS_READ_ONLY_REFUSED.has(first) && REDIS_READ_COMMANDS.has(c.name);
}

describe('db-readonly fixture', () => {
  it('has vectors of every dialect, reads and writes', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(40);
    for (const d of ['postgres', 'mysql', 'sqlite', 'redis'] as const) {
      expect(vectors.some((v) => v.dialect === d && v.readOnly)).toBe(true);
      expect(vectors.some((v) => v.dialect === d && !v.readOnly)).toBe(true);
    }
  });

  it.each(vectors.map((v) => [v.dialect, v.text, v.readOnly] as const))('%s: %j only reads: %s', (dialect, text, readOnly) => {
    expect(dialect === 'redis' ? redisOnlyReads(text) : sqlOnlyReads(text, dialect)).toBe(readOnly);
  });
});
