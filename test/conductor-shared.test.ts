import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMcApi } from '../src/renderer/src/bridge/mcApi';
import { agentName, normalizeConductorChannel, TASK_REASON_STARTS, TASK_REASONS, taskReason } from '../src/shared/conductor';
import { translate } from '../src/shared/i18n';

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

  it('translates the reasons unimux saves with a task, as the backend still writes them', () => {
    const of = (text: string) => [taskReason(text, (key, params) => translate('pl', key, params)), taskReason(text, (key, params) => translate('en', key, params))];
    expect(of('The turn was interrupted.')).toEqual(['Praca agenta została przerwana.', 'The agent’s work was interrupted.']);
    expect(of('Not started: sign in')).toEqual(['Nie uruchomiono: sign in', 'Not started: sign in']);
    expect(of('The turn failed: out of tokens')[0]).toBe('Tura agenta nie powiodła się: out of tokens');
    expect(of('The turn failed:')[0]).toBe('Tura agenta nie powiodła się.');
    expect(of('constructor')).toEqual(['constructor', 'constructor']);
    const rust = ['unimux-app/src/orchestration/conductor.rs', 'unimux-mcp/src/service/mod.rs'].map((file) => readFileSync(`src-tauri/crates/${file}`, 'utf8')).join('\n');
    for (const text of [...Object.keys(TASK_REASONS), ...Object.keys(TASK_REASON_STARTS)]) expect(rust, text).toContain(`"${text}`);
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
    await mc.chat.channels.stopTask('c', 'r', 'unimux:b');
    expect(calls).toEqual([
      ['chat:channels:list', 'p'], ['chat:channels:save', channel], ['chat:channels:remove', 'c'],
      ['chat:channels:reroute', 'c', 'r', ['unimux:b']], ['chat:channels:stopTask', 'c', 'r', 'unimux:b'],
    ]);
  });
});
