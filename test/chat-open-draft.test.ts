// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';

// The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the imports.
const src = '../src/renderer/src/';
let createOpenAgentDraft: any; let pickThreadForAgent: any;
beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', features: async () => ({}), on: () => () => {} } });
  ({ createOpenAgentDraft, pickThreadForAgent } = await import(/* @vite-ignore */ `${src}agent/openThread`));
});

const t = (id: string, o: Record<string, unknown> = {}) => ({ id, agentRef: 'builtin:claude', projectId: 'p', archived: false, updatedAt: 1, ...o }) as never;
const deps = (threads: unknown[]) => ({
  setAppMode: vi.fn(), ensureIndex: vi.fn(async () => threads as never), activeProjectId: () => 'p', hasProject: (id: string) => id !== 'gone',
  switchProject: vi.fn(), openThread: vi.fn(), openDraft: vi.fn(), seed: vi.fn(),
});

describe('openAgentDraft', () => {
  it('picks the newest unarchived thread of the agent in the project', () => {
    const list = [t('old', { updatedAt: 1 }), t('new', { updatedAt: 5 }), t('arch', { updatedAt: 9, archived: true }), t('other', { updatedAt: 9, projectId: 'q' })];
    expect(pickThreadForAgent(list, 'builtin:claude', 'p')?.id).toBe('new');
    expect(pickThreadForAgent(list, 'builtin:codex', 'p')).toBeNull();
  });
  it('opens the given thread in Agent mode with the text in the composer, unsent', async () => {
    const d = deps([t('a', { projectId: 'q' })]);
    await createOpenAgentDraft(d)({ threadId: 'a' }, 'Refresh the card');
    expect(d.setAppMode).toHaveBeenCalledWith('agent');
    expect(d.switchProject).toHaveBeenCalledWith('q');
    expect(d.openThread).toHaveBeenCalledWith('a');
    expect(d.seed).toHaveBeenCalledWith('a', 'Refresh the card');
  });
  it("reuses the agent's newest thread in the project", async () => {
    const d = deps([t('m', { updatedAt: 3 })]);
    await createOpenAgentDraft(d)({ agentRef: 'builtin:claude', projectId: 'p' }, 'hi');
    expect(d.switchProject).not.toHaveBeenCalled();
    expect(d.openThread).toHaveBeenCalledWith('m');
    expect(d.seed).toHaveBeenCalledWith('m', 'hi');
  });
  it('opens a draft when the agent has no thread in the project', async () => {
    const d = deps([]);
    await createOpenAgentDraft(d)({ agentRef: 'builtin:codex', projectId: 'p' }, 'hi');
    expect(d.openThread).not.toHaveBeenCalled();
    expect(d.openDraft).toHaveBeenCalledWith('builtin:codex', 'p');
    expect(d.seed).toHaveBeenCalledWith('draft:builtin:codex:p', 'hi');
  });
  it('rejects an unknown thread', async () => {
    const d = deps([]);
    await expect(createOpenAgentDraft(d)({ threadId: 'gone' }, 'x')).rejects.toThrow('unknown thread');
    expect(d.setAppMode).not.toHaveBeenCalled();
  });
  it('rejects a thread of a project that was removed, before anything moves', async () => {
    const d = deps([t('orphan', { projectId: 'gone' })]);
    await expect(createOpenAgentDraft(d)({ threadId: 'orphan' }, 'x')).rejects.toThrow('unknown project');
    await expect(createOpenAgentDraft(d)({ agentRef: 'builtin:claude', projectId: 'gone' }, 'x')).rejects.toThrow('unknown project');
    for (const moved of [d.setAppMode, d.switchProject, d.openThread, d.openDraft, d.seed]) expect(moved).not.toHaveBeenCalled();
  });
});
