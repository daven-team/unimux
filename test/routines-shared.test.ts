// test/routines-shared.test.ts
import { describe, expect, it } from 'vitest';
import { normalizeRoutine, normalizeWebhookPort, WEBHOOK_PORT } from '../src/shared/routines';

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

  it('reads what 1.3.1 added, and a routine without it stays as it was', () => {
    const plain = normalizeRoutine(base)!;
    expect(Object.keys(plain)).not.toEqual(expect.arrayContaining(['model']));
    expect(normalizeRoutine(plain)).toEqual(plain);
    const more = { schedule: { kind: 'webhook' }, model: { provider: 'codex', model: 'm', effort: null }, oneThread: true, threadId: 't', hookToken: 's', failures: 2 };
    expect(normalizeRoutine({ ...plain, ...more })).toEqual({ ...plain, ...more });
    expect(normalizeRoutine({ ...plain, model: { provider: 'codex' } })!.model).toEqual({ provider: 'codex', model: null, effort: null });
    expect(normalizeRoutine({ ...plain, model: null, oneThread: false, threadId: '', hookToken: 1, failures: 0 })).toEqual(plain);
    // It would run with another model than the user chose.
    for (const model of ['m', {}, { provider: 'No' }, { provider: 'codex', model: 1 }]) expect(normalizeRoutine({ ...plain, model }), JSON.stringify(model)).toBeNull();
  });

  it('needs a prompt for an agent and none for a workflow', () => {
    const target = { kind: 'workflow', workflowId: 'w', projectId: 'p' };
    expect(normalizeRoutine({ ...base, prompt: '', target })).toMatchObject({ prompt: '', target });
    expect(normalizeRoutine({ ...base, prompt: '' })).toBeNull();
    expect(normalizeRoutine({ ...base, target: { ...target, workflowId: '' } })).toBeNull();
  });

  it('takes only a port that a user may have', () => {
    expect([WEBHOOK_PORT, 1024, 65_535].map(normalizeWebhookPort)).toEqual([47_615, 1024, 65_535]);
    for (const port of [undefined, null, 80, 65_536, 5000.5, '5000']) expect(normalizeWebhookPort(port)).toBeUndefined();
  });

  it('keeps a cell target and does not turn on a routine without an explicit `enabled`', () => {
    const target = { kind: 'cell', projectId: 'p', profileId: 'claude', cellMode: 'reuse' };
    expect(normalizeRoutine({ ...base, target, cellId: 'c' })).toMatchObject({ target, cellId: 'c' });
    expect(normalizeRoutine({ ...base, target: { ...target, cellMode: 'other' } })).toBeNull();
    expect(normalizeRoutine({ ...base, enabled: undefined })!.enabled).toBe(false);
  });
});
