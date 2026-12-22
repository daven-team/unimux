import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  normalizeMcpServers, RESERVED_ENV_NAMES, RESERVED_MCP_NAME, serverAppliesTo, type McpScopeQuery, type McpServerDef,
} from '../src/shared/mcpServers';
import { normalizeState } from '../src/shared/state';

// The same cases run in Rust (normalize/mcp_servers.rs, matches_the_shared_cases).
const { cases } = JSON.parse(readFileSync('test/fixtures/mcp-servers-normalize.json', 'utf8')) as {
  cases: { name: string; input: unknown; out: McpServerDef[] | null }[];
};

const SERVER: McpServerDef = { id: 's1', name: 'github', transport: 'stdio', command: 'npx', enabled: true, scope: {} };
const Q: McpScopeQuery = { projectId: null, agentRef: null, profileId: null, named: [], strict: false };

describe('settings.mcpServers', () => {
  // The text also pins the key order: the Rust side must write the same bytes.
  it.each(cases)('$name', ({ input, out }) => {
    expect(normalizeMcpServers(input)).toEqual(out ?? undefined);
    expect(JSON.stringify(normalizeMcpServers(input) ?? null)).toBe(JSON.stringify(out));
  });

  it('a normalized list stays the same', () => {
    for (const { out } of cases) expect(normalizeMcpServers(out)).toEqual(out ?? undefined);
  });

  it('reserved names', () => {
    expect(RESERVED_MCP_NAME).toBe('unimux');
    expect(RESERVED_ENV_NAMES).toEqual([
      'PATH', 'HOME', 'USERPROFILE', 'NODE_OPTIONS', 'UNIMUX_MCP_TOKEN', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT',
    ]);
  });

  it('the state keeps the list and drops an empty one', () => {
    const load = (settings: object) => normalizeState({ version: 1, projects: [], settings } as never, 'win32')!.settings;
    expect(load({ mcpServers: [SERVER, { ...SERVER, id: 's2', name: 'unimux' }] }).mcpServers).toEqual([SERVER]);
    expect(load({ mcpServers: [{ id: 'x' }] })).not.toHaveProperty('mcpServers');
    expect(load({})).not.toHaveProperty('mcpServers');
  });
});

describe('serverAppliesTo', () => {
  it('scope match', () => {
    const s = { ...SERVER, scope: { projects: ['p1'] } };
    expect(serverAppliesTo(s, { ...Q, projectId: 'p2' })).toBe(false);
    expect(serverAppliesTo(s, { ...Q, projectId: 'p2', named: [s.name] })).toBe(true);
    expect(serverAppliesTo({ ...s, enabled: false }, { ...Q, projectId: 'p1' })).toBe(false);
    expect(serverAppliesTo({ ...SERVER, scope: {} }, { ...Q, strict: true })).toBe(false);
  });

  it('every non-empty list has to contain its value', () => {
    const s = { ...SERVER, scope: { projects: ['p1', 'p2'], agents: ['unimux:reviewer'], profiles: [] } };
    expect(serverAppliesTo(s, { ...Q, projectId: 'p2', agentRef: 'unimux:reviewer' })).toBe(true);
    expect(serverAppliesTo(s, { ...Q, projectId: 'p2' })).toBe(false);
    expect(serverAppliesTo(s, { ...Q, agentRef: 'unimux:reviewer' })).toBe(false);
    expect(serverAppliesTo({ ...SERVER, scope: { profiles: ['claude-opus'] } }, { ...Q, profileId: 'claude-opus' })).toBe(true);
    expect(serverAppliesTo({ ...SERVER, scope: { profiles: ['claude-opus'] } }, { ...Q, profileId: 'codex-high' })).toBe(false);
    expect(serverAppliesTo(SERVER, Q)).toBe(true);
  });

  it('a file of the project names only servers whose scope it is in', () => {
    const s = { ...SERVER, scope: { projects: ['p1'] } };
    const file = { ...Q, named: ['github'], namedInScope: true };
    expect(serverAppliesTo(s, { ...file, projectId: 'p2' })).toBe(false);
    expect(serverAppliesTo(s, { ...file, projectId: 'p1', strict: true })).toBe(true);
    expect(serverAppliesTo(s, { ...file, projectId: 'p2', strict: true })).toBe(false);
  });

  it('strict takes only the named servers, and never a disabled one', () => {
    expect(serverAppliesTo(SERVER, { ...Q, strict: true, named: ['github'] })).toBe(true);
    expect(serverAppliesTo(SERVER, { ...Q, strict: true, named: ['linear'] })).toBe(false);
    expect(serverAppliesTo({ ...SERVER, enabled: false }, { ...Q, strict: true, named: ['github'] })).toBe(false);
  });
});
