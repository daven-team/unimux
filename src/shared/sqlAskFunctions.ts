// Settings > Advanced "PostgreSQL functions that always ask" (1.2.8): the unimux MCP `query` of an agent asks the user first
// when a PostgreSQL statement calls one of these, like a write. The built-in list is the Rust one (PG_SIDE_EFFECTS in
// src-tauri/crates/unimux-app/src/mcp_app/db_query.rs, test/settings.test.ts keeps them equal); the user's entries
// (`settings.agentSqlAskFunctions`) only add to it. The Rust port of the normalization is normalize_sql_ask_functions in
// src-tauri/crates/unimux-state/src/normalize/settings.rs.

/** PostgreSQL functions that always ask, each a prefix (`lo_` covers lo_export and lo_unlink). Shown read-only in Settings. */
export const BUILT_IN_SQL_ASK_FUNCTIONS: readonly string[] = [
  'pg_terminate_backend',
  'pg_cancel_backend',
  'pg_reload_conf',
  'pg_rotate_logfile',
  'pg_switch_wal',
  'pg_promote',
  'pg_create_restore_point',
  'pg_wal_replay_pause',
  'pg_wal_replay_resume',
  'pg_logical_emit_message',
  'pg_notify',
  'pg_import_system_collations',
  'setval',
  'nextval',
  'lo_',
  'pg_file_',
  'pg_stat_reset',
  'pg_create_',
  'pg_drop_',
  'pg_replication_origin_',
  'pg_replication_slot_advance',
  'dblink',
  'pg_read_file',
  'pg_read_binary_file',
  'pg_ls_',
  'pg_stat_file',
  'query_to_xml',
  'cursor_to_xml',
  'ts_stat',
  'ts_rewrite',
  'pg_background_',
  'http',
];

/** Most entries the user may list, and the longest name of one (PostgreSQL's identifier limit; a trailing `*` does not count). */
export const SQL_ASK_FUNCTIONS_MAX = 200;
export const SQL_ASK_FUNCTION_CHARS = 63;

const NAME = /^[a-z_][a-z0-9_$]*$/;

/**
 * The user's entries as saved: each trimmed and lower case, kept only when it is a bare name (no schema) at most 63 characters
 * long, maybe ending in `*` (every function starting with the name). Repeats dropped (the first one stays), at most 200.
 * Anything that is not an array counts as none.
 */
export function normalizeSqlAskFunctions(value: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(value)) return out;
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const name = entry.trim().toLowerCase();
    const bare = name.endsWith('*') ? name.slice(0, -1) : name;
    if (!NAME.test(bare) || bare.length > SQL_ASK_FUNCTION_CHARS || out.includes(name)) continue;
    out.push(name);
    if (out.length === SQL_ASK_FUNCTIONS_MAX) break;
  }
  return out;
}

/**
 * The text of the Settings field: one name per line, or separated by commas or spaces. A name counts in every schema, so
 * "net.http_get" and "wyplata(int)" are read as their function; `refused` is what is no name, as it was typed.
 */
export function readSqlAskFunctions(text: string): { names: string[]; refused: string[] } {
  const names: string[] = [];
  const refused: string[] = [];
  for (const typed of text.replace(/\([^()]*\)/g, ' ').split(/[\s,;]+/).filter(Boolean)) {
    const [name] = normalizeSqlAskFunctions([typed.slice(typed.lastIndexOf('.') + 1)]);
    if (name !== undefined && names.includes(name)) continue;
    if (name === undefined || names.length === SQL_ASK_FUNCTIONS_MAX) refused.push(typed);
    else names.push(name);
  }
  return { names, refused };
}
