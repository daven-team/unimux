import { describe, expect, it } from 'vitest';
import { normalizeUsagePlans } from '../src/shared/usageLedger';
import { normalizeState } from '../src/shared/state';

const A = 'acct-0123456789abcdef';
describe('settings.usagePlans', () => {
  it('keeps valid entries only and rounds to cents', () => {
    expect(normalizeUsagePlans({
      [A]: { planId: 'claude-max-20x', monthlyUsd: 200.004, currency: 'USD' },
      'acct-zz': { monthlyUsd: 5 },
      'acct-fedcba9876543210': { monthlyUsd: -1, planId: 'Bad Id!' },
      'acct-1111111111111111': { monthlyUsd: 10001, currency: 'EUR' },
    })).toEqual({ [A]: { planId: 'claude-max-20x', monthlyUsd: 200, currency: 'USD' } });
  });
  it('is absent when empty or not an object', () => {
    for (const v of [undefined, null, 'x', [], {}, { [A]: {} }]) expect(normalizeUsagePlans(v)).toBeUndefined();
  });
  it('survives normalizeState and leaves other settings alone', () => {
    const s = normalizeState({ version: 1, projects: [], settings: { usagePlans: { [A]: { monthlyUsd: 20 } } } } as never, 'win32')!;
    expect(s.settings.usagePlans).toEqual({ [A]: { monthlyUsd: 20 } });
    expect(normalizeState({ version: 1, projects: [] } as never, 'win32')!.settings).not.toHaveProperty('usagePlans');
  });
  it('keeps at most 64 entries in key order', () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 70; i++) many[`acct-${i.toString(16).padStart(16, '0')}`] = { monthlyUsd: i };
    const out = normalizeUsagePlans(many)!;
    expect(Object.keys(out)).toHaveLength(64);
    expect(Object.keys(out)[63]).toBe(`acct-${(63).toString(16).padStart(16, '0')}`);
  });
  it('drops a raw invalid map in normalizeState', () => {
    const s = normalizeState({ version: 1, projects: [], settings: { usagePlans: { bad: 1 } } } as never, 'win32')!;
    expect(s.settings).not.toHaveProperty('usagePlans');
  });
});
