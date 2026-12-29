import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultState, normalizeState } from '../src/shared/state';
import { BUILT_IN_SQL_ASK_FUNCTIONS, readSqlAskFunctions } from '../src/shared/sqlAskFunctions';

describe('agent tools settings (1.2.8)', () => {
  const load = (key: 'agentTools' | 'agentToolsConfirm', value: unknown) => {
    const raw = JSON.parse(JSON.stringify(defaultState())) as { settings: Record<string, unknown> };
    if (value === undefined) delete raw.settings[key];
    else raw.settings[key] = value;
    return normalizeState(raw)!.settings[key];
  };

  it('agent tools switches default to on, only false turns them off', () => {
    for (const key of ['agentTools', 'agentToolsConfirm'] as const) {
      expect(defaultState().settings[key]).toBe(true);
      expect(load(key, undefined)).toBe(true);
      expect(load(key, 'no')).toBe(true);
      expect(load(key, 0)).toBe(true);
      expect(load(key, false)).toBe(false);
      expect(load(key, true)).toBe(true);
    }
  });
});

describe('PostgreSQL functions that always ask (1.2.8)', () => {
  const load = (value: unknown) => {
    const raw = JSON.parse(JSON.stringify(defaultState())) as { settings: Record<string, unknown> };
    if (value === undefined) delete raw.settings.agentSqlAskFunctions;
    else raw.settings.agentSqlAskFunctions = value;
    return normalizeState(raw)!.settings.agentSqlAskFunctions;
  };

  // The same vectors as sql_ask_functions_keep_bare_lower_case_names_deduped_and_capped (unimux-state normalize/mod.rs).
  it('keep bare lower-case names, deduped and capped', () => {
    expect(defaultState().settings.agentSqlAskFunctions).toEqual([]);
    expect(load(undefined)).toEqual([]);
    expect(load('audit_log')).toEqual([]);
    expect(load({ 0: 'audit_log' })).toEqual([]);
    expect(load([
      '  Audit_Log ', 'notify_*', 'net.http_get', 'a b', '1x', '*', 'x**', 'f$1', 5, null, 'audit_log', 'NOTIFY_*', '',
      `${String.fromCharCode(0xa0)}_x${String.fromCharCode(0xfeff)}`, 'zażółć', '"quoted"', 'x-y', `${String.fromCharCode(0x212a)}ill`,
    ])).toEqual(['audit_log', 'notify_*', 'f$1', '_x', 'kill']);
    const long = 'a'.repeat(63);
    expect(load([long, `${long}*`, `${long}b`])).toEqual([long, `${long}*`]);
    const kept = load(Array.from({ length: 250 }, (_, i) => `f${i}`));
    expect(kept).toHaveLength(200);
    expect([kept[0], kept[199]]).toEqual(['f0', 'f199']);
  });

  it('reads the Settings field one per line or comma separated', () => {
    expect(readSqlAskFunctions('audit_log\n Notify_* ,,x y\n\naudit_log')).toEqual({ names: ['audit_log', 'notify_*', 'x', 'y'], refused: [] });
    expect(readSqlAskFunctions('')).toEqual({ names: [], refused: [] });
  });

  it('reads a function with its schema or its arguments, and tells what is no name', () => {
    expect(readSqlAskFunctions('net.http_get\npublic.wyplata()\nnotify(text, int)\nNet.HTTP_*\nhttp_get')).toEqual({ names: ['http_get', 'wyplata', 'notify', 'http_*'], refused: [] });
    expect(readSqlAskFunctions('net.*\nwypłata\naudit_log\n*')).toEqual({ names: ['audit_log'], refused: ['net.*', 'wypłata', '*'] });
    const many = readSqlAskFunctions(Array.from({ length: 201 }, (_, i) => `f${i}`).join('\n'));
    expect([many.names.length, many.refused]).toEqual([200, ['f200']]);
  });

  it('shows the built-in list the Rust check uses', () => {
    const rust = readFileSync(resolve(__dirname, '../src-tauri/crates/unimux-app/src/mcp_app/db_query.rs'), 'utf8');
    const block = /const PG_SIDE_EFFECTS: &\[&str\] = &\[([\s\S]*?)\n\];/.exec(rust);
    expect(block).not.toBeNull();
    const names = [...block![1].replace(/\/\/[^\n]*/g, '').matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(20);
    expect([...BUILT_IN_SQL_ASK_FUNCTIONS]).toEqual(names);
  });
});

describe('Settings > Wygląd (1.3.0)', () => {
  it('has the theme, the density, the size of the terminal text and what moves, declared nowhere else', async () => {
    // A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's lazy .tsx section components.
    const registryPath = '../src/renderer/src/settings/registry';
    const { SETTINGS_SECTIONS } = (await import(/* @vite-ignore */ registryPath)) as { SETTINGS_SECTIONS: Array<{ id: string; titleKey: string; icon: string; group: string; rows: Array<{ id: string; titleKey: string }> }> };
    const appearance = SETTINGS_SECTIONS.find((s) => s.id === 'appearance');
    expect(appearance).toMatchObject({ titleKey: 'Wygląd', icon: 'palette', group: 'app' });
    expect(appearance!.rows.map((r) => r.id)).toEqual(['theme', 'density', 'fontSize', 'startAnimation', 'movingFaces']);
    const others = SETTINGS_SECTIONS.filter((s) => s.id !== 'appearance').flatMap((s) => s.rows);
    expect(others.filter((r) => ['fontSize', 'font-size'].includes(r.id) || r.titleKey === appearance!.rows[2].titleKey)).toEqual([]);
  });
});
