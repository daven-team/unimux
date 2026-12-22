// test/mcp-budget.test.ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MCP_BUDGET, baselineFor, checkBudget, estimateTokens, variantSize } from '../scripts/mcp-bench-lib.mjs';

const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));

describe('MCP token budget', () => {
  it('estimates tokens as characters / 3.6', () => {
    expect(estimateTokens(3600)).toBe(1000);
    expect(estimateTokens(10)).toBe(3);
  });
  it('measures what the model sees', () => {
    const s = variantSize([{ name: 'a', description: 'b', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }], 'hi');
    const toolsChars = JSON.stringify([{ name: 'a', description: 'b', input_schema: { type: 'object' } }]).length;
    expect(s).toEqual({ tools: 1, toolsChars, instructionsChars: 4, tokens: Math.round((toolsChars + 4) / 3.6) });
  });
  it('holds Claude to +15 % and Codex and ACP to +10 %', () => {
    expect(MCP_BUDGET).toEqual({ claude: 0.15, codex: 0.10, acp: 0.10 });
    const base = { variants: { 'claude/worker': { tokens: 1000 }, 'codex/worker': { tokens: 1000 }, 'acp/worker': { tokens: 1000 } } };
    const with_ = (v: string, tokens: number) => ({ variants: { ...base.variants, [v]: { tokens } } });
    const row = (d: any, v: string) => checkBudget(base, d).find((r: any) => r.variant === v)!;
    expect(row(with_('claude/worker', 1150), 'claude/worker').ok).toBe(true);
    expect(row(with_('claude/worker', 1151), 'claude/worker').ok).toBe(false);
    expect(row(with_('codex/worker', 1100), 'codex/worker').ok).toBe(true);
    expect(row(with_('acp/worker', 1101), 'acp/worker').ok).toBe(false);
  });
  it('compares an Agent-mode session with the 1.2.8 member', () => {
    const base = { variants: { 'claude/member': { tokens: 900 } } };
    expect(baselineFor('claude/agentSession', base)).toEqual({ tokens: 900 });
    expect(checkBudget(base, { variants: { 'codex/agentSession': { tokens: 10 } } })[0].ok).toBe(false);
  });
  it('the current catalogs stay within the 1.2.8 budget', () => {
    const base = json('test/fixtures/mcp-budget-1.2.8.json');
    const dump = json('test/fixtures/mcp-catalog-dump.json');
    expect(Object.keys(base.variants).filter((v) => !(v in dump.variants))).toEqual([]);
    expect(checkBudget(base, dump).filter((r: any) => !r.ok)).toEqual([]);
  });
});

describe('MCP token budget of the golden catalogs', () => {
  const golden = json('test/golden/mcp-tools.json');
  const baseline = json('test/fixtures/mcp-budget-1.2.8.json');
  const VARIANTS = ['claude', 'codex', 'acp'].flatMap((c) => ['coordinator', 'worker', 'member', 'agentSession'].map((r) => `${c}/${r}`));
  it('covers every variant of the golden file', () => {
    expect(Object.keys(golden).filter((k) => k.includes('/')).sort()).toEqual([...VARIANTS].sort());
  });
  it.each(VARIANTS)('%s stays within its budget', (key) => {
    const base = baselineFor(key, baseline)!.tokens;
    const limit = Math.floor(base * (key.startsWith('claude/') ? 1.15 : 1.1));
    expect(variantSize(golden[key].tools, golden[key].instructions).tokens).toBeLessThanOrEqual(limit);
  });
});
