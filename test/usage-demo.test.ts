import { describe, expect, it } from 'vitest';
import { SCREENS } from '../scripts/screens/tour.mjs';
import { usageTranscripts } from '../scripts/screens/usage-demo.mjs';

describe('demo usage of the screen tour', () => {
  const now = Date.UTC(2026, 11, 21, 12, 0, 0);
  const files = usageTranscripts({ cwd: 'C:/demo/atlas', now }).map(({ path, text }) => ({ path: path.replace(/\\/g, '/'), text, rows: text.trimEnd().split('\n').map((line) => JSON.parse(line)) }));
  const [claude, codex] = files;

  it('has several days of Claude and of Codex, one model each, in one folder', () => {
    const days = (rows: any[]) => new Set(rows.map((row) => row.timestamp.slice(0, 10))).size;
    expect(days(claude.rows)).toBeGreaterThan(7);
    expect(days(codex.rows)).toBeGreaterThan(7);
    expect(new Set(claude.rows.map((row) => row.message.model))).toEqual(new Set(['claude-opus-5-5']));
    expect(codex.rows.filter((row) => row.type === 'turn_context').map((row) => row.payload.model)).toEqual(['gpt-6.2-sol']);
    expect(new Set([...claude.rows.map((row) => row.cwd), ...codex.rows.slice(0, 2).map((row) => row.payload.cwd)])).toEqual(new Set(['C:/demo/atlas']));
    expect(files.every(({ rows }) => rows.every((row) => Date.parse(row.timestamp) <= now))).toBe(true);
  });
  it('is written the way the ledger reads it', () => {
    expect(claude.path).toMatch(/^\.claude\/projects\/[^/]+\/[^/]+\/subagents\/[^/]+\.jsonl$/);
    expect(codex.path).toMatch(/^\.codex\/archived_sessions\/rollout-[^/:]+\.jsonl$/);
    // A line without its newline waits for the rest of it.
    expect(files.every(({ text }) => text.endsWith('\n'))).toBe(true);
    // Every call counts once.
    expect(new Set(claude.rows.map((row) => `${row.message.id}:${row.requestId}`)).size).toBe(claude.rows.length);
    const counts = codex.rows.filter((row) => row.type === 'event_msg').map((row) => row.payload.info.total_token_usage.total_tokens);
    expect(new Set(counts).size).toBe(counts.length);
  });
  it('belongs to the usage screen, which has an app of its own', () => {
    const screen = SCREENS.find((s) => s.name === 'usage')!;
    expect(screen.prepare).toBeTypeOf('function');
    expect(SCREENS.filter((s) => s.mode === screen.mode && s.feature === screen.feature).map((s) => s.name)).toEqual(['usage']);
  });
});
