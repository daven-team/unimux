// test/usage-rings.test.ts
import { describe, expect, it } from 'vitest';
import { attentionCount, buildRings, fitRings, isOldReading, paceLeft, ringAccount, ringTone, withAttentionRing } from '../src/shared/usageRings';
import type { LimitWindow, ProviderUsage } from '../src/shared/usage';

const NOW = 1_800_000_000_000;
const sec = (ms: number) => Math.floor(ms / 1000);
const card = (p: Partial<ProviderUsage>): ProviderUsage => ({ accountId: 'claude:main', provider: 'claude', status: 'ok', windows: [], fetchedAt: NOW, source: 'live', ...p });
const w = (id: '5h' | '7d', used: number, resetsInMs: number) => ({ id, usedPercent: used, resetsAt: sec(NOW + resetsInMs) });

describe('usage rings', () => {
  it('tones from remaining percent', () => {
    expect([null, 30, 29.9, 10, 9.9, 0].map(ringTone)).toEqual(['provider', 'provider', 'warning', 'warning', 'danger', 'danger']);
  });
  it('reads the main account, else the eligible one with the least room', () => {
    const a = card({ accountId: 'a', windows: [w('5h', 20, 3600e3)] });
    const b = card({ accountId: 'b', windows: [w('5h', 90, 3600e3)] });
    const gone = card({ accountId: 'c', status: 'expired', active: true });
    expect(ringAccount([a, b, gone])!.accountId).toBe('b');
    expect(ringAccount([a, { ...b, active: true }])!.accountId).toBe('b');
    expect(ringAccount([gone])).toBeNull();
  });
  it('has the week outside and the short window inside, each in its own tone, and the least left of all for the order', () => {
    const [r] = buildRings({ usage: { providers: [card({ active: true, windows: [w('5h', 95, 3600e3), w('7d', 24, 86400e3)] })] }, extra: {}, nowMs: NOW });
    expect(r).toMatchObject({ provider: 'claude', tone: 'danger', critical: 5, outer: { kind: '7d', left: 76, tone: 'provider' }, inner: { kind: '5h', left: 5, tone: 'danger' } });
  });
  it('has one ring for one window, the worst week of several, and skips a middle window for the week', () => {
    const ring = (windows: LimitWindow[]) => { const { outer, inner } = buildRings({ usage: { providers: [] }, extra: { gemini: windows }, nowMs: NOW })[0]; return [outer && [outer.kind, outer.left, outer.label], inner && [inner.kind, inner.left]]; };
    const at = sec(NOW + 3600e3);
    const window = (kind: LimitWindow['kind'], usedPercent: number, label?: string): LimitWindow => ({ kind, usedPercent, resetsAt: at, ...(label && { label }) });
    expect(ring([window('5h', 60)])).toEqual([['5h', 40, undefined], null]);
    expect(ring([window('daily', 20), window('monthly', 50, 'Pro')])).toEqual([['monthly', 50, 'Pro'], ['daily', 80]]);
    expect(ring([window('7d', 10), window('7d-opus', 92), window('daily', 99), window('5h', 0)])).toEqual([['7d-opus', 8, undefined], ['5h', 100]]);
  });
  it('keeps the known one of two windows when the other has been reset without a new reading', () => {
    const past = card({ active: true, source: 'cache', status: 'error', windows: [w('5h', 80, -60e3), w('7d', 24, 86400e3)] });
    expect(buildRings({ usage: { providers: [past] }, extra: {}, nowMs: NOW })[0]).toMatchObject({ critical: 76, outer: { left: 76 }, inner: { left: null, tone: 'provider' } });
  });
  it('knows what an even pace would leave: the share of the window that is still ahead', () => {
    const pace = (kind: LimitWindow['kind'], aheadMs: number) => paceLeft({ kind, resetsAt: (NOW + aheadMs) / 1000 }, NOW);
    const H = 3600e3; const D = 24 * H;
    // Halfway, just reset, almost over.
    expect([pace('5h', 2.5 * H), pace('7d', 4.34 * D), pace('5h', 5 * H), pace('7d', 7 * D), pace('5h', 60e3), pace('5h', 1)]).toEqual([50, 62, 100, 100, 0, 0]);
    // At the reset and past it there is nothing to say until a new reading.
    expect([pace('5h', 0), pace('7d', -60e3)]).toEqual([null, null]);
    // A clock a few minutes off or a long month is still the start; a clock moved by hours or days is not a pace.
    expect([pace('5h', 5 * H + 5 * 60e3), pace('monthly', 31 * D), pace('5h', 7 * H), pace('7d', 9 * D)]).toEqual([100, 100, null, null]);
    // No length, no reset, no time.
    expect([pace('credits', D), paceLeft({ kind: '5h', resetsAt: 0 }, NOW), paceLeft({ kind: '5h', resetsAt: Number.NaN }, NOW), paceLeft({ kind: '5h', resetsAt: sec(NOW) }, Number.NaN)]).toEqual([null, null, null, null]);
  });
  it('tells numbers that were not read just now', () => {
    const windows = [w('5h', 20, 3600e3)];
    expect([card({ windows }), card({ windows, source: 'log' }), card({ windows, source: 'cache', status: 'error', error: 'http-500' })].map(isOldReading)).toEqual([false, true, true]);
  });
  it('unknown and odd readings never look like a full or empty ring', () => {
    const past = card({ active: true, source: 'cache', status: 'error', windows: [w('5h', 80, -60e3)] });
    const fresh = card({ provider: 'codex', accountId: 'codex:main', active: true, windows: [] });
    const over = card({ accountId: 'x', active: true, windows: [{ id: '5h', usedPercent: 140, resetsAt: 0 }] });
    const rings = buildRings({ usage: { providers: [past, fresh] }, extra: {}, nowMs: NOW });
    expect(rings.map((r) => [r.provider, r.critical, r.tone])).toEqual([['claude', null, 'provider'], ['codex', null, 'provider']]);
    expect(buildRings({ usage: { providers: [over] }, extra: {}, nowMs: NOW })[0].critical).toBe(0);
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
    expect(ring([credits])).toMatchObject({ provider: 'grok', tone: 'warning', critical: 25, outer: { kind: 'credits', left: 25 }, inner: null });
    expect(ring([credits, { kind: 'daily', usedPercent: 10, resetsAt: sec(NOW + 3600e3) }])).toMatchObject({ tone: 'provider', critical: 90 });
  });
  it('keeps a Claude ring while the accounts have something to say, also without an account', () => {
    const quiet = { providers: [] };
    const loud = { providers: [], accountsReadOnly: 'C:/data/accounts.json', setAside: [{ recordId: 'a', restoring: false }] };
    expect([attentionCount(quiet, 'claude', false), attentionCount(quiet, 'claude', true), attentionCount(loud, 'claude', false), attentionCount(loud, 'codex', true)]).toEqual([0, 1, 2, 0]);
    expect(withAttentionRing([], 0)).toEqual([]);
    expect(withAttentionRing([], 2)).toMatchObject([{ provider: 'claude', tone: 'provider', critical: null, outer: null, inner: null }]);
    const rings = buildRings({ usage: { providers: [card({ active: true, windows: [w('5h', 10, 3600e3)] })] }, extra: {}, nowMs: NOW });
    expect(withAttentionRing(rings, 1)).toEqual(rings);
  });
});
