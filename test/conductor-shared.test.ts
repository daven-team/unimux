import { describe, expect, it } from 'vitest';
import { createMcApi } from '../src/renderer/src/bridge/mcApi';
import { agentName, normalizeConductorChannel } from '../src/shared/conductor';

describe('conductor channel', () => {
  const full = { id: 'c', name: 'T', projectId: 'p', leadAgentRef: 'unimux:a', memberAgentRefs: ['unimux:a', 'unimux:b', 'unimux:b'], maxParallel: 40, maxAutoAssignmentsPerRequest: 0 };

  it('normalizes like Rust', () => {
    expect(normalizeConductorChannel(full))
      .toEqual({ id: 'c', name: 'T', projectId: 'p', leadAgentRef: 'unimux:a', memberAgentRefs: ['unimux:b'], maxParallel: 8, maxAutoAssignmentsPerRequest: 1 });
    expect(normalizeConductorChannel({ id: 'c' })).toBeNull();
    expect(normalizeConductorChannel({ ...full, maxParallel: 'x', maxAutoAssignmentsPerRequest: undefined })).toMatchObject({ maxParallel: 2, maxAutoAssignmentsPerRequest: 8 });
    for (const key of ['id', 'name', 'projectId', 'leadAgentRef', 'memberAgentRefs']) expect(normalizeConductorChannel({ ...full, [key]: '' }), key).toBeNull();
    expect(normalizeConductorChannel({ ...full, memberAgentRefs: Array.from({ length: 20 }, (_, n) => `user:m${n}`) })?.memberAgentRefs).toHaveLength(12);
  });

  it('names agents', () => {
    expect(agentName('project:p1:code-reviewer')).toBe('code-reviewer');
    expect(agentName('builtin:claude')).toBe('claude');
  });

  it('maps the bridge methods to their channels', async () => {
    const calls: unknown[][] = [];
    const mc = createMcApi({ invoke: async (...args: unknown[]) => void calls.push(args), send: () => {}, on: () => () => {} } as never);
    const channel = normalizeConductorChannel(full)!;
    await mc.chat.channels.list('p');
    await mc.chat.channels.save(channel);
    await mc.chat.channels.remove('c');
    await mc.chat.channels.reroute('c', 'r', ['unimux:b']);
    expect(calls).toEqual([
      ['chat:channels:list', 'p'], ['chat:channels:save', channel], ['chat:channels:remove', 'c'],
      ['chat:channels:reroute', 'c', 'r', ['unimux:b']],
    ]);
  });
});
