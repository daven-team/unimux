// The shared types of automation: who started a thread on its own, and the actor ids of threads.
import { describe, expect, it } from 'vitest';
import { isAutomationOrigin, threadActor } from '../src/shared/orchestration';
import fixture from './fixtures/chat-events/all-variants.json';

describe('orchestration types', () => {
  it('accepts the three origins and nothing else', () => {
    expect(isAutomationOrigin({ kind: 'routine', routineId: 'r', runId: 'u' })).toBe(true);
    expect(isAutomationOrigin({ kind: 'workflow', runId: 'u', stepId: 's' })).toBe(true);
    expect(isAutomationOrigin({ kind: 'conductor', channelId: 'c' })).toBe(true);
    expect(isAutomationOrigin({ kind: 'routine', routineId: 'r' })).toBe(false);
    expect(isAutomationOrigin({ kind: 'cron' })).toBe(false);
    for (const other of [null, undefined, 'routine', [], { kind: 'toString' }]) expect(isAutomationOrigin(other)).toBe(false);
  });
  it('names thread actors', () => expect(threadActor('ab')).toBe('thread:ab'));
  it('has a wait origin in the event fixture', () => {
    expect(JSON.stringify(fixture)).toContain('"origin":"wait"');
  });
});
