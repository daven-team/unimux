// The MCP docs name every tool the 1.3.0 catalogs list. The groups behind `unimux_more` are in no list, but `help` has a
// topic for each, so the topics of its schema count too.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const docs = ['docs/MCP.md', 'docs/MCP.en.md'].map((f) => [f, readFileSync(join(root, f), 'utf8')] as const);
const golden = JSON.parse(readFileSync(join(root, 'test/golden/mcp-tools.json'), 'utf8')) as Record<string, unknown>;
const names = new Set<string>();
const collect = (v: unknown): void => {
  if (Array.isArray(v)) v.forEach(collect);
  else if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.name === 'string' && 'inputSchema' in o) {
      names.add(o.name);
      if (o.name === 'help') {
        const schema = o.inputSchema as { properties?: { topic?: { enum?: string[] } } };
        for (const topic of schema.properties?.topic?.enum ?? []) names.add(topic);
      }
    }
    Object.values(o).forEach(collect);
  }
};
for (const [key, row] of Object.entries(golden)) if (/^(claude|codex|acp)\//.test(key)) collect(row);

describe('MCP docs', () => {
  it('found the 1.3.0 catalog variants', () => {
    for (const n of ['usage', 'library', 'threads', 'agents', 'skills', 'mcpServers', 'dashboard', 'waits', 'routines', 'workflows', 'unimux_more']) expect(names).toContain(n);
  });
  it.each(docs)('%s documents every listed tool and help topic', (_f, text) => {
    for (const n of [...names, 'approval', 'workflow_answer', 'routine_no_update', 'charts', 'dashboard-scripts']) expect(text, n).toContain(`\`${n}\``);
  });
});
