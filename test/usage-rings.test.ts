// test/usage-rings.test.ts
import { describe, expect, it } from 'vitest';
import { attentionCount, buildRings, fitRings, paceRemaining, ringAccount, ringTone, withAttentionRing } from '../src/shared/usageRings';
import type { LimitWindow, ProviderUsage } from '../src/shared/usage';

const NOW = 1_800_000_000_000;
const sec = (ms: number) => Math.floor(ms / 1000);
const card = (p: Partial<ProviderUsage>): ProviderUsage => ({ accountId: 'claude:main', provider: 'claude', status: 'ok', windows: [], fetchedAt: NOW, source: 'live', ...p });
const w = (id: '5h' | '7d', used: number, resetsInMs: number) => ({ id, usedPercent: used, resetsAt: sec(NOW + resetsInMs) });

describe('usage rings', () => {
  it('tones from remaining percent', () => {
    expect([null, 30, 29.9, 10, 9.9, 0].map(ringTone)).toEqual(['provider', 'provider', 'warning', 'warning', 'danger', 'danger']);
  });
  it('pace is the share of the window still ahead', () => {
    expect(paceRemaining({ kind: '5h', usedPercent: 0, resetsAt: sec(NOW + 150 * 60000) }, NOW)).toBe(50);
    expect(paceRemaining({ kind: 'credits', usedPercent: 0, resetsAt: 0 }, NOW)).toBeNull();
  });
  it('reads the main account, else the eligible one with the least room', () => {
    const a = card({ accountId: 'a', windows: [w('5h', 20, 3600e3)] });
    const b = card({ accountId: 'b', windows: [w('5h', 90, 3600e3)] });
    const gone = card({ accountId: 'c', status: 'expired', active: true });
    expect(ringAccount([a, b, gone])!.accountId).toBe('b');
    expect(ringAccount([a, { ...b, active: true }])!.accountId).toBe('b');
    expect(ringAccount([gone])).toBeNull();
  });
  it('builds outer 5h, inner 7d and the tone of the lower one', () => {
    const [r] = buildRings({ usage: { providers: [card({ active: true, windows: [w('5h', 40, 3600e3), w('7d', 95, 86400e3)] })] }, extra: {}, nowMs: NOW });
    expect(r).toMatchObject({ provider: 'claude', outer: 60, inner: 5, outerKind: '5h', innerKind: '7d', tone: 'danger', critical: 5 });
  });
  it('unknown and odd readings never look like a full or empty ring', () => {
    const past = card({ active: true, source: 'cache', status: 'error', windows: [w('5h', 80, -60e3)] });
    const fresh = card({ provider: 'codex', accountId: 'codex:main', active: true, windows: [] });
    const over = card({ accountId: 'x', active: true, windows: [{ id: '5h', usedPercent: 140, resetsAt: 0 }] });
    const rings = buildRings({ usage: { providers: [past, fresh] }, extra: {}, nowMs: NOW });
    expect(rings.map((r) => [r.provider, r.outer, r.tone])).toEqual([['claude', null, 'provider'], ['codex', null, 'provider']]);
    expect(buildRings({ usage: { providers: [over] }, extra: {}, nowMs: NOW })[0].outer).toBe(0);
    expect(JSON.stringify(rings)).not.toContain('NaN');
  });
  it('adds providers that report limits from elsewhere and collapses the least critical', () => {
    const rings = buildRings({ usage: { providers: [card({ active: true, windows: [w('5h', 10, 3600e3)] })] }, extra: { gemini: [{ kind: 'daily', usedPercent: 85, resetsAt: sec(NOW + 3600e3) }] }, nowMs: NOW });
    expect(rings.map((r) => r.provider)).toEqual(['claude', 'gemini']);
    const { shown, overflow } = fitRings(rings, 1);
    expect(shown).toEqual([]);
    expect(overflow.map((r) => r.provider)).toEqual(['claude', 'gemini']);
    expect(fitRings(rings, 2).shown.map((r) => r.provider)).toEqual(['claude', 'gemini']);
    const three = [...rings, { ...rings[0], provider: 'codex', critical: 50 }];
    expect(fitRings(three, 2)).toMatchObject({ shown: [{ provider: 'gemini' }], overflow: [{ provider: 'claude' }, { provider: 'codex' }] });
  });
  it('shows the credits of a provider that reports nothing else, and prefers a window with a length', () => {
    const credits = { kind: 'credits' as const, usedPercent: 75, resetsAt: 0 };
    const ring = (windows: LimitWindow[]) => buildRings({ usage: { providers: [] }, extra: { grok: windows }, nowMs: NOW })[0];
    expect(ring([credits])).toMatchObject({ provider: 'grok', outer: 25, inner: null, outerKind: 'credits', tone: 'warning', pace: null, critical: 25 });
    expect(ring([credits, { kind: 'daily', usedPercent: 10, resetsAt: sec(NOW + 3600e3) }])).toMatchObject({ outer: 90, outerKind: 'daily', inner: null });
  });
  it('keeps a Claude ring while the accounts have something to say, also without an account', () => {
    const quiet = { providers: [] };
    const loud = { providers: [], accountsReadOnly: 'C:/data/accounts.json', setAside: [{ recordId: 'a', restoring: false }] };
    expect([attentionCount(quiet, 'claude', false), attentionCount(quiet, 'claude', true), attentionCount(loud, 'claude', false), attentionCount(loud, 'codex', true)]).toEqual([0, 1, 2, 0]);
    expect(withAttentionRing([], 0)).toEqual([]);
    expect(withAttentionRing([], 2)).toMatchObject([{ provider: 'claude', outer: null, tone: 'provider', critical: null }]);
    const rings = buildRings({ usage: { providers: [card({ active: true, windows: [w('5h', 10, 3600e3)] })] }, extra: {}, nowMs: NOW });
    expect(withAttentionRing(rings, 1)).toEqual(rings);
  });
});
