import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { claudeTranscript, codexRollout } from '../scripts/synthetic-transcripts.mjs';

const parse = (text: string) => text.trim().split('\n').map((l) => JSON.parse(l));

describe('synthetic transcripts', () => {
  it('writes Claude lines whose usage adds up and whose message ids are unique', () => {
    const t = claudeTranscript({ session: 's1', lines: 50, startMs: Date.UTC(2026, 11, 1), dayMs: 86_400_000 });
    const rows = parse(t.text).filter((r: { type: string }) => r.type === 'assistant');
    const sum = rows.reduce((n: number, r: { message: { usage: Record<string, number> } }) => n + Object.values(r.message.usage).reduce((a, b) => a + b, 0), 0);
    expect(rows.length).toBeGreaterThan(0);
    expect(sum).toBe(t.tokens);
    expect(new Set(rows.map((r: { message: { id: string } }) => r.message.id)).size).toBe(rows.length);
    expect(rows.reduce((n: number, r: { message: { usage: Record<string, number> } }) => n + r.message.usage.cache_read_input_tokens, 0)).toBe(t.cached);
  });
  it('writes Codex token_count events with growing totals', () => {
    const t = codexRollout({ session: 'c1', events: 20, startMs: Date.UTC(2026, 11, 1) });
    const infos = parse(t.text).filter((r: { payload?: { type?: string } }) => r.payload?.type === 'token_count').map((r: { payload: { info: Record<string, Record<string, number>> } }) => r.payload.info);
    const totals = infos.map((i) => i.total_token_usage.total_tokens);
    expect(totals).toHaveLength(20);
    expect(totals).toEqual([...totals].sort((a, b) => a - b));
    expect(totals.at(-1)).toBe(t.tokens);
    // The ledger adds up the last calls, the totals only name them.
    expect(infos.reduce((n, i) => n + i.last_token_usage.total_tokens, 0)).toBe(t.tokens);
    expect(infos.reduce((n, i) => n + i.last_token_usage.cached_input_tokens, 0)).toBe(t.cached);
  });
  it('keeps every time inside the span it was given, on whole lines', () => {
    const [startMs, dayMs] = [Date.UTC(2026, 11, 1), 3_600_000];
    const t = claudeTranscript({ session: 's1', lines: 50, startMs, dayMs });
    const times = parse(t.text).map((r: { timestamp: string }) => Date.parse(r.timestamp));
    expect(Math.min(...times)).toBeGreaterThanOrEqual(startMs);
    expect(Math.max(...times)).toBeLessThan(startMs + dayMs);
    // A last line without its newline would wait for the next scan.
    expect(t.text.endsWith('\n')).toBe(true);
    expect(codexRollout({ session: 'c1', events: 1, startMs }).text.endsWith('\n')).toBe(true);
  });
});
