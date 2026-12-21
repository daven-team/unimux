import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { staleEntries } from '../scripts/check-prices.mjs';

describe('price staleness check', () => {
  it('flags entries verified more than 90 days ago', () => {
    const rows = [{ provider: 'claude', model: 'a', verifiedAt: '2026-09-21' }, { provider: 'claude', model: 'b', verifiedAt: '2026-09-22' }];
    expect(staleEntries(rows, '2026-12-21').map((e: { model: string }) => e.model)).toEqual(['a']);
  });
  it('only warns: exit code 0 even when everything is old', () => {
    const r = spawnSync(process.execPath, ['scripts/check-prices.mjs', '--today', '2099-01-01'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/warning: \d+ price entries and \d+ plans were verified more than 90 days ago/);
  });
  it('rejects a missing or invalid --today with one error line', () => {
    for (const args of [['--today'], ['--today', '2026-02-30'], ['--today', 'tomorrow']]) {
      const r = spawnSync(process.execPath, ['scripts/check-prices.mjs', ...args], { encoding: 'utf8' });
      expect(r.status).toBe(1);
      expect(r.stderr.trim()).toMatch(/^check-prices: --today needs a YYYY-MM-DD day, got .+$/);
    }
  });
});
