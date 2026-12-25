/** The rule of the unimux tools and their questions; `unimux_mcp::agent_tools` reads the same cases. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { agentToolsOf } from '../src/shared/agentTools';

const cases = JSON.parse(readFileSync('test/fixtures/agent-tools-rule.json', 'utf8')) as { settings: object; rule: object }[];

it('counts the tools as on, and asks whoever had turned them off', () => {
  expect(cases).toHaveLength(4);
  for (const { settings, rule } of cases) expect(agentToolsOf(settings), JSON.stringify(settings)).toEqual(rule);
  expect(agentToolsOf({})).toEqual({ on: true, asks: true });
});
