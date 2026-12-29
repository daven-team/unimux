// @vitest-environment jsdom
// What stands for the texts of a ready agent in the language of the app (`AgentEntry.shown`): the list shows it, the file stays as it is.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { formFromEntry } from '../src/renderer/src/catalog/agentForm';
import type { AgentEntry } from '../src/shared/catalog';

const entry = (part: object = {}): AgentEntry => ({
  agentRef: 'unimux:reviewer', scope: 'unimux', projectId: null, path: 'C:/reviewer.md', hash: '1', readByClaude: false, problems: [], editable: true,
  def: {
    name: 'reviewer', description: 'Reviews changes.', tools: null, model: null, color: null, instructions: '', extra: {},
    unimux: { provider: 'claude', model: null, effort: null, permission: null, skills: [], mcpServers: [], icon: null, color: null, displayName: 'Recenzent', title: 'Znajduje problemy', starters: ['Sprawdź zmiany.'], subagents: [], strictMcp: null, from: 'code-reviewer', extra: {} },
  },
  ...part,
});
let catalogAgents: (entries: AgentEntry[], views: [], permission: 'ask') => { name: string; job: string; starters: string[] }[];
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined) });
  // A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
  const path = '../src/renderer/src/catalog/agentFeed';
  ({ catalogAgents } = await import(/* @vite-ignore */ path));
});
const inList = (part?: object) => {
  const [{ name, job, starters }] = catalogAgents([entry(part)], [], 'ask');
  return { name, job, starters };
};

describe('an agent that came ready', () => {
  it('shows its texts in the language of the app, and each other one as its file says it', () => {
    const own = { name: 'Recenzent', job: 'Znajduje problemy', starters: ['Sprawdź zmiany.'] };
    expect(inList()).toEqual(own);
    expect(inList({ shown: { name: 'Reviewer' } })).toEqual({ ...own, name: 'Reviewer' });
    expect(inList({ shown: { title: 'Finds problems', starters: ['Check my changes.'] } })).toEqual({ name: 'Recenzent', job: 'Finds problems', starters: ['Check my changes.'] });
  });

  it('is edited with the texts of its file', () => {
    const { displayName, title, starters } = formFromEntry(entry({ shown: { name: 'Reviewer', title: 'Finds problems', starters: ['Check.'] } }), { provider: 'claude', permission: 'ask' });
    expect([displayName, title, starters]).toEqual(['Recenzent', 'Znajduje problemy', 'Sprawdź zmiany.']);
  });

  it('has nothing to show for a file that cannot be read', () => {
    expect(inList({ shown: { name: 'Reviewer', title: 'Finds', starters: ['Check.'] }, problems: [{ code: 'invalidFrontmatter', field: null, detail: '' }] })).toEqual({ name: 'reviewer', job: '', starters: [] });
  });
});
