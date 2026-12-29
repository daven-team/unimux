// @vitest-environment jsdom
// What stands for the texts of a ready agent in the language of the app (`AgentEntry.shown`): the list shows it, the file stays as it is.
import { act, createElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { formFromEntry } from '../src/renderer/src/catalog/agentForm';
import type { AgentDefinition, AgentEntry } from '../src/shared/catalog';
import { mount, type Mounted } from './helpers/dom';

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

  it('is edited with the texts that are shown', () => {
    const { displayName, title, starters } = formFromEntry(entry({ shown: { name: 'Reviewer', starters: ['Check.'] } }), { provider: 'claude', permission: 'ask' });
    expect([displayName, title, starters]).toEqual(['Reviewer', 'Znajduje problemy', 'Check.']);
  });

  it('has nothing to show for a file that cannot be read', () => {
    expect(inList({ shown: { name: 'Reviewer', title: 'Finds', starters: ['Check.'] }, problems: [{ code: 'invalidFrontmatter', field: null, detail: '' }] })).toEqual({ name: 'reviewer', job: '', starters: [] });
  });
});

describe('the file of an agent that came ready', () => {
  const REF = 'unimux:reviewer';
  const ENGLISH = { name: 'Reviewer', title: 'Finds problems', starters: ['Check my changes.'] };
  const save = vi.fn(); const read = vi.fn();
  let file: any; let saveTyped: () => Promise<boolean>;
  const onDisk = (part: object = {}) => read.mockResolvedValue({ ok: true, entry: entry(part) });
  const written = () => (save.mock.calls.at(-1)?.[1] as AgentDefinition | undefined)?.unimux;
  beforeAll(async () => {
    const path = '../src/renderer/src/catalog/agentFile';
    file = await import(/* @vite-ignore */ path);
    saveTyped = () => file.saveTyped(REF, 'name');
  });
  beforeEach(async () => {
    save.mockReset().mockImplementation(async (_ref: string, def: AgentDefinition) => ({ ok: true, entry: { ...entry(), def } }));
    Object.assign((globalThis as any).mc, { catalog: { read, save } });
    onDisk({ shown: ENGLISH });
    file.forgetTyped(REF);
    await file.readAgentFile(REF);
  });

  let now: any; let mounted: Mounted | null = null;
  /** `now` is what a page of the file sees. */
  async function watch(): Promise<void> {
    mounted = await mount(createElement(() => { now = file.useAgentFile(REF); return null; }));
  }
  afterEach(async () => { await mounted?.unmount(); mounted = null; });

  it('gets what was changed, and every other text stays in its own words', async () => {
    await file.changeAgent(REF, (form: object) => ({ ...form, icon: 'owl' }));
    expect(written()).toEqual({ ...entry().def.unimux, icon: 'owl' });
    file.typeInto(REF, 'name', 'Ada');
    expect(await saveTyped()).toBe(true);
    expect(written()).toEqual({ ...entry().def.unimux, icon: 'owl', displayName: 'Ada' });
  });

  it('is not written for a text that is shown or that it has already', async () => {
    for (const text of ['Reviewer', 'Recenzent']) {
      file.typeInto(REF, 'name', 'Ada');
      file.typeInto(REF, 'name', text);
      expect(await saveTyped()).toBe(true);
    }
    expect(save).not.toHaveBeenCalled();
  });

  it('follows each letter that is typed, also past the words of the file', async () => {
    await watch();
    const PLACES = [['name', 'displayName', 'Recenzent', 'Recenzent dnia'], ['purpose', 'title', 'Znajduje problemy', 'Znajduje problemy w kodzie']] as const;
    for (const [field, key, own, text] of PLACES) {
      await act(async () => file.readAgentFile(REF));
      for (let end = 1; end <= text.length; end++) {
        await act(async () => file.typeInto(REF, field, text.slice(0, end)));
        expect(now.typed[field].text).toBe(text.slice(0, end));
      }
      await act(async () => { expect(await file.saveTyped(REF, field)).toBe(true); });
      expect([text.startsWith(own), written()?.[key]]).toEqual([true, text]);
    }
  });

  it('is no conflict any more once the text it had is typed again', async () => {
    await watch();
    await act(async () => file.typeInto(REF, 'name', 'Ada'));
    onDisk({ def: { ...entry().def, unimux: { ...entry().def.unimux!, displayName: 'Theirs' } } });
    await act(async () => file.readAgentFile(REF));
    await act(async () => file.typeInto(REF, 'name', 'Recenzent'));
    expect(now.typed).toEqual({});
  });

  it('is no conflict when only the language of the app changed while the user typed', async () => {
    file.typeInto(REF, 'name', 'Ada');
    onDisk();
    await file.readAgentFile(REF);
    expect(await saveTyped()).toBe(true);
    expect(written()?.displayName).toBe('Ada');
  });
});
