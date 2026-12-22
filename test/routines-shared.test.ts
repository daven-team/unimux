// test/routines-shared.test.ts
import { describe, expect, it } from 'vitest';
import { normalizeRoutine } from '../src/shared/routines';

const base = { id: 'r', name: 'Daily', enabled: true, prompt: 'p', target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'p' }, schedule: { kind: 'daily', time: '09:00' } };

describe('routines shared', () => {
  it('drops broken routines and fills defaults', () => {
    expect(normalizeRoutine({ id: 'x' })).toBeNull();
    const r = normalizeRoutine({ id: 'r', name: 'Daily', enabled: true, prompt: 'p', target: { kind: 'agent', agentRef: 'builtin:claude', projectId: 'p' }, schedule: { kind: 'daily', time: '09:00' } })!;
    expect([r.timezone, r.missedPolicy, r.limitPolicy, r.maxRunsPerDay, r.quiet]).toEqual(['local', 'skip', 'waitForReset', 24, false]);
  });

  it('keeps every kind of schedule and drops the ones out of range', () => {
    const schedule = (s: unknown) => normalizeRoutine({ ...base, schedule: s })?.schedule ?? null;
    const good = [
      { kind: 'hourly', minute: 59 }, { kind: 'daily', time: '23:59' }, { kind: 'weekdays', time: '00:00' }, { kind: 'weekly', day: 0, time: '09:00' },
      { kind: 'monthly', day: 31, time: '09:00' }, { kind: 'interval', minutes: 10_080, anchor: 5 }, { kind: 'once', at: 5 }, { kind: 'cron', expr: '*/5 * * * *' },
    ];
    for (const s of good) expect(schedule(s)).toEqual(s);
    const bad = [
      { kind: 'hourly', minute: 60 }, { kind: 'daily', time: '9:00' }, { kind: 'daily', time: '24:00' }, { kind: 'weekly', day: 7, time: '09:00' },
      { kind: 'monthly', day: 0, time: '09:00' }, { kind: 'interval', minutes: 9, anchor: 0 }, { kind: 'interval', minutes: 10 }, { kind: 'once' },
      { kind: 'cron', expr: '* * *' }, { kind: 'yearly' }, null, [],
    ];
    for (const s of bad) expect(schedule(s), JSON.stringify(s)).toBeNull();
  });

  it('never drops only the check script, because it decides whether the agent starts', () => {
    const checkScript = { argv: ['python', 'check.py'], projectId: 'p' };
    expect(normalizeRoutine({ ...base, checkScript })!.checkScript).toEqual(checkScript);
    expect(normalizeRoutine({ ...base, checkScript: null })).not.toHaveProperty('checkScript');
    expect(normalizeRoutine({ ...base, checkScript: { argv: 'python' } })).toBeNull();
  });

  it('keeps a cell target and does not turn on a routine without an explicit `enabled`', () => {
    const target = { kind: 'cell', projectId: 'p', profileId: 'claude', cellMode: 'reuse' };
    expect(normalizeRoutine({ ...base, target, cellId: 'c' })).toMatchObject({ target, cellId: 'c' });
    expect(normalizeRoutine({ ...base, target: { ...target, cellMode: 'other' } })).toBeNull();
    expect(normalizeRoutine({ ...base, enabled: undefined })!.enabled).toBe(false);
  });
});
