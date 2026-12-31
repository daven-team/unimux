// @vitest-environment jsdom
// The page of the agents and skills: the ready agents, the user's own ones, and the two halves with their search.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, AgentEntry } from '../src/shared/catalog';
import type { SkillEntry } from '../src/shared/skills';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

/** Outside the node TypeScript project, so it is imported through a computed path. */
const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);

const entryOf = (agentRef: string, def: Partial<AgentDefinition> = {}, o: Partial<AgentEntry> = {}): AgentEntry => {
  const [scope, ...rest] = agentRef.split(':');
  const name = rest.at(-1)!;
  return {
    agentRef, scope, editable: true, path: `C:\\${name}.md`, hash: '1', projectId: scope === 'project' ? rest[0] : null, readByClaude: false, problems: [],
    def: { name, description: '', tools: null, model: null, color: null, instructions: '', unimux: null, extra: {}, ...def },
    ...o,
  } as unknown as AgentEntry;
};

let agents: AgentEntry[];
let skills: SkillEntry[];
/** A write that has to wait. */
let gate: Promise<void> | null;
let refusal: string | null;
const listeners = new Map<string, Set<() => void>>();
const changed = (channel = 'catalog:changed') => act(async () => { for (const cb of [...listeners.get(channel) ?? []]) cb(); });
const saveAgent = vi.fn(async (ref: string, def: AgentDefinition, _hash: string | null) => {
  await gate;
  if (refusal) return { ok: false, code: refusal };
  const entry = entryOf(ref, def);
  agents = [...agents, entry];
  return { ok: true, entry };
});
const saveSkill = vi.fn(async (ref: string, _text: string, _hash: string | null) => ({ ok: true, entry: { skillRef: ref, mirrors: [] } }));
const removeAgent = vi.fn(async (ref: string) => { agents = agents.filter(({ agentRef }) => agentRef !== ref); return { ok: true }; });

let React: any; let store: any; let views: any; let agentUi: any; let pageStore: any; let toast: any; let parts: any[]; let page: Mounted;
let READY: { id: string; title: string; category: string; description: string }[];
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (testId: string) => act(async () => { q(testId).click(); });
const settle = (check: () => void) => vi.waitFor(async () => { await act(async () => { await Promise.resolve(); }); check(); }, 10_000);
const offered = () => [...document.querySelectorAll('[data-testid^="starter-add-"]')].map((el) => el.getAttribute('data-testid')!.slice('starter-add-'.length));
const own = () => [...document.querySelectorAll('[data-testid="ready-own-agents"] .ui-item')].map((el) => el.getAttribute('data-testid'));
const cards = (shelf: string) => [...document.querySelectorAll(`[data-testid="${shelf}"] .ui-item`)].map((el) => el.getAttribute('data-testid'));
const open = async () => {
  await page?.unmount();
  page = await mount(React.createElement('div', null, ...parts.map((part, i) => React.createElement(part, { key: i }))));
};
const project = (id: string | null) => store.update((s: any) => ({
  ...s,
  projects: id === null ? [] : [{ ...s.projects[0], id, name: 'Shop', path: 'C:\\p', tabs: [], activeTabId: null, archive: [] }],
  activeProjectId: id,
}));

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      features: async () => ({ agentMode: true }),
      on: (channel: string, cb: () => void) => {
        const set = listeners.get(channel) ?? new Set();
        listeners.set(channel, set.add(cb));
        return () => set.delete(cb);
      },
      catalog: { list: async () => agents, read: async (ref: string) => ({ ok: true, entry: agents.find(({ agentRef }) => agentRef === ref) }), save: saveAgent, remove: removeAgent },
      skills: { list: async () => skills, read: async () => ({ ok: false, code: 'notFound' }), save: saveSkill },
      workflows: { list: async () => [] },
      routines: { list: async () => [] },
      providers: { list: async () => [], secretNames: async () => [] },
      chat: {
        list: async () => [], visible: vi.fn(), channels: { list: async () => [] },
        removalFacts: async () => ({ ok: true, facts: { plan: 'p', chats: 0, archived: 0, working: 0, asking: 0, queued: 0, files: 0, bytes: 0, projects: [], routines: [], workflows: [], paused: [], waits: 0, cards: 0, groups: [], providers: [], worktrees: [] } }),
        removeForGood: async ({ agentRef }: { agentRef: string }) => { await removeAgent(agentRef); return { ok: true, answer: { left: [] } }; },
      },
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  store = await load('store');
  await (await load('features')).loadFeatures();
  views = await load('catalog/views');
  agentUi = await load('agent/agentUi');
  pageStore = await load('catalog/newAgentStore');
  toast = await load('ui/Toast');
  READY = (await load('starterGallery/content/agents')).STARTER_AGENTS;
  parts = [(await load('catalog/readyPage/ReadyPage')).default, (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost];
}, 120_000);

beforeEach(async () => {
  agents = [];
  skills = [];
  gate = null;
  refusal = null;
  for (const f of [saveAgent, saveSkill, removeAgent]) f.mockClear();
  toast.clearToasts();
  views.chooseReadyTab('agents');
  pageStore.clearNewAgent();
  agentUi.useAgentUi.setState({ visibleThreadId: null, draft: null, newAgentIn: null, selectedAgentRef: null });
  store.update((s: any) => ({ ...s, projects: s.projects.length ? s.projects : [{ id: 'p' }], settings: { ...s.settings, language: 'pl', appMode: 'agent', agentModeNoticeSeen: true, defaultProvider: undefined } }));
  project('p');
  store.setUi({ railView: 'skills' });
  await open();
});
afterEach(() => page.unmount());

describe('the page of the agents and skills', () => {
  it('begins with the ready agents by what they are for, when there are no own ones', async () => {
    expect(q('ready-own-agents')).toBeNull();
    expect([...document.querySelectorAll('.ui-page__part')].map((el) => el.textContent)).toEqual(['Kod', 'Strony i wygląd', 'Teksty', 'Dane', 'Na co dzień']);
    expect(offered().sort()).toEqual(READY.map(({ id }) => id).sort());
    expect(await axeViolations(q('skills-page'))).toEqual([]);
  });

  it('has its halves and the search right after the title, so the button at the end moves neither of them', async () => {
    const parts = () => [...q('skills-page').querySelector('.ui-page__head')!.children].map((el) => el.className);
    for (const [tab, button] of [['agents', 'ready-new-agent'], ['skills', 'skill-new']]) {
      await click(`ready-tab-${tab}`);
      expect(parts(), tab).toEqual(['ui-page__title', 'ui-page__start', 'ui-page__end']);
      for (const id of ['ready-tab-agents', 'ready-tab-skills', 'skills-search']) expect(q(id).closest('.ui-page__start'), id).not.toBeNull();
      expect(q(button).closest('.ui-page__end'), button).not.toBeNull();
    }
  });

  it('adds an agent with one press where it stands, and shows it on top only the next time', async () => {
    const before = cards('ready-code');
    q('starter-add-bug-hunter').focus();
    await click('starter-add-bug-hunter');
    await changed();
    expect(saveAgent.mock.calls[0].slice(0, 1)).toEqual(['unimux:tropiciel-bledow']);
    expect(saveAgent.mock.calls[0][1].unimux).toMatchObject({ displayName: 'Tropiciel błędów', permission: null, from: 'bug-hunter', skills: ['find-the-cause', 'bug-report'] });
    expect(saveSkill.mock.calls.map(([ref]) => ref)).toEqual(['user:find-the-cause', 'user:bug-report']);
    expect([cards('ready-code'), q('starter-add-bug-hunter'), q('starter-has-bug-hunter').textContent, document.activeElement]).toEqual([before, null, 'Dodano', q('starter-bug-hunter')]);
    expect(own()).toEqual([]);
    await open();
    expect([own().length, q('starter-bug-hunter')]).toEqual([1, null]);
  });

  it('does not offer one whose words the user changed, and offers it again once it is deleted', async () => {
    agents = [entryOf('unimux:moj', { unimux: { displayName: 'Mój recenzent', from: 'code-reviewer' } as never, instructions: 'Po mojemu.' }), entryOf('unimux:drugi')];
    await open();
    expect([offered().includes('code-reviewer'), own()]).toEqual([false, ['ready-agent-unimux-moj', 'ready-agent-unimux-drugi']]);
    for (const [slug, next] of [['unimux-moj', 'ready-agent-unimux-drugi'], ['unimux-drugi', 'ready-new-agent']]) {
      q(`ready-menu-${slug}`).focus();
      await click(`ready-menu-${slug}`);
      await act(async () => { [...document.querySelectorAll<HTMLElement>('.ui-menu [role="menuitem"]')].find((el) => el.textContent!.startsWith('Usuń'))!.click(); });
      await settle(() => expect(q('confirm-ok')).not.toBeNull());
      await click('confirm-ok');
      await changed();
      await settle(() => expect(document.activeElement).toBe(q(next)));
    }
    expect([offered().includes('code-reviewer'), q('ready-own-agents')]).toEqual([true, null]);
  });

  it('knows one that was made before the files said where an agent comes from', async () => {
    const { description } = READY.find(({ id }) => id === 'bug-hunter')!;
    agents = [entryOf('unimux:stary', { description, instructions: 'The text of an earlier version.', unimux: { displayName: 'Tropiciel błędów' } as never })];
    await open();
    expect([offered().includes('bug-hunter'), offered().includes('code-reviewer')]).toEqual([false, true]);
  });

  it('gives a card back when what was added on this visit is deleted', async () => {
    await click('starter-add-teacher');
    await changed();
    expect(q('starter-has-teacher')).not.toBeNull();
    agents = [];
    await changed();
    expect([q('starter-has-teacher'), q('starter-add-teacher') !== null]).toEqual([null, true]);
  });

  it('adds every one that was pressed while another is still being written, each once', async () => {
    let release = () => {};
    gate = new Promise((resolve) => { release = resolve; });
    await click('starter-add-organizer');
    await click('starter-add-organizer');
    await click('starter-add-teacher');
    expect(['organizer', 'teacher', 'morning-brief'].map((id) => q(`starter-add-${id}`).getAttribute('aria-busy'))).toEqual(['true', 'true', null]);
    await act(async () => { release(); });
    await settle(() => expect(q('starter-has-teacher')).not.toBeNull());
    expect(saveAgent).toHaveBeenCalledTimes(2);
  });

  it('says why one was not added, and offers it still', async () => {
    refusal = 'io';
    await click('starter-add-organizer');
    expect(toast.toastRows().map(({ text }: { text: string }) => text)).toEqual([expect.stringContaining('Nie udało się')]);
    await click('starter-organizer');
    await click('gallery-add');
    // In its preview it is said there.
    expect([q('gallery-failure').textContent, toast.toastRows().length, q('gallery-add') !== null]).toEqual([expect.stringContaining('Nie udało się'), 1, true]);
  });

  it('shows the whole agent, and adds it from there and writes to it', async () => {
    await click('starter-code-reviewer');
    const text = q('gallery-preview').textContent!;
    for (const part of ['Metoda przeglądu kodu', 'Sprawdź moje zmiany, zanim zrobię commit.', 'You review code changes.', 'Po angielsku, bo czyta to agent.']) expect(text).toContain(part);
    expect(await axeViolations(q('gallery-preview'))).toEqual([]);
    await click('gallery-add-write');
    await settle(() => expect(agentUi.useAgentUi.getState().draft).toMatchObject({ agentRef: 'unimux:recenzent-kodu', projectId: 'p' }));
    expect([q('gallery-preview'), store.getUi().railView]).toEqual([null, null]);
  });

  it('offers a chat in the preview once it was added there', async () => {
    await click('starter-code-guide');
    await click('gallery-add');
    expect([q('gallery-added') !== null, q('gallery-add'), q('gallery-change')]).toEqual([true, null, null]);
    await click('gallery-write');
    await settle(() => expect(agentUi.useAgentUi.getState().draft).toMatchObject({ agentRef: expect.stringMatching(/^unimux:/) }));
  });

  it('takes one to the page of a new agent to change it first', async () => {
    await click('starter-teacher');
    await click('gallery-change');
    expect(pageStore.useNewAgent.getState().form).toMatchObject({ base: { id: 'teacher' }, name: READY.find(({ id }) => id === 'teacher')!.title });
    expect([agentUi.useAgentUi.getState().newAgentIn, store.getUi().railView, saveAgent.mock.calls.length]).toEqual(['p', null, 0]);
  });

  it('only adds where no project is open', async () => {
    agents = [entryOf('unimux:moj')];
    await act(async () => project(null));
    await open();
    expect([q('ready-agent-unimux-moj').tabIndex, q('ready-menu-unimux-moj')]).toEqual([-1, null]);
    await click('starter-teacher');
    expect(['gallery-add', 'gallery-add-write', 'gallery-change'].map((id) => q(id) !== null)).toEqual([true, false, false]);
  });

  it('says what is of the project and which file cannot be used', async () => {
    agents = [entryOf('project:p:lokalny', { unimux: { title: 'Pilnuje bazy' } as never }), entryOf('project:other:obcy'), entryOf('unimux:zepsuty', {}, { editable: false, problems: [{ code: 'yaml', field: null, detail: '' }] as never })];
    await open();
    expect(own()).toEqual(['ready-agent-project-p-lokalny', 'ready-agent-unimux-zepsuty']);
    expect([q('ready-agent-project-p-lokalny').textContent, q('ready-agent-unimux-zepsuty').textContent]).toEqual([expect.stringContaining('Ten projekt · Pilnuje bazy'), expect.stringContaining('Nie można użyć pliku agenta')]);
  });

  it('is searched in the language that is shown, in both halves with one text', async () => {
    const search = q('skills-search').querySelector('input')!;
    await typeInto(search, 'tropiciel');
    expect(offered()).toEqual(['bug-hunter']);
    await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } })); });
    await settle(() => expect(q('ready-tab-agents').textContent).toBe('Agents'));
    expect(offered()).toEqual([]);
    expect(q('skills-page').textContent).toContain('tropiciel');
    await typeInto(search, 'commit');
    await click('ready-tab-skills');
    expect([(q('skills-search').querySelector('input') as HTMLInputElement).value, offered().includes('commit-message')]).toEqual(['commit', true]);
  });

  it('changes the half by keyboard and keeps the focus on the tabs, and what was added stays marked', async () => {
    await click('starter-add-teacher');
    q('ready-tab-agents').focus();
    await press(q('ready-tab-agents'), 'ArrowRight');
    expect([document.activeElement, q('ready-tab-skills').getAttribute('aria-selected'), q('skill-new') !== null]).toEqual([q('ready-tab-skills'), 'true', true]);
    expect([...document.querySelectorAll('.ui-page__part')].map((el) => el.textContent)).toEqual(['Kod', 'Strony i wygląd', 'Teksty', 'Dane', 'Praca i agenci']);
    await press(q('ready-tab-skills'), 'ArrowLeft');
    expect([document.activeElement, q('starter-has-teacher') !== null]).toEqual([q('ready-tab-agents'), true]);
  });
});
