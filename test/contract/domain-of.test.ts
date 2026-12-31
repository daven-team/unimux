import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { domainOf } from '../../scripts/gen-ipc-contract.mjs';

describe('1.3.0 IPC domains', () => {
  it.each([
    ['chat:start', 'chat'], ['agentFiles:list', 'agent_files'], ['providers:list', 'providers'], ['ledger:report', 'ledger'],
    ['catalog:list', 'catalog'], ['skills:list', 'catalog'], ['mcpServers:test', 'mcp_servers'],
    ['dashboard:get', 'dashboard'], ['routines:list', 'routines'], ['workflows:run', 'routines'], ['waits:list', 'routines'],
    ['usage:get', 'accounts'], ['app:features', 'app'], ['browser:open', 'browser'],
  ])('%s -> %s', (channel, domain) => {
    expect(domainOf(channel)).toBe(domain);
  });
});
