// @vitest-environment jsdom
// The page of a new agent: what it shows, what it writes and where it leads.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, AgentEntry } from '../src/shared/catalog';
import { setCatalogAgents, useDirectory } from '../src/renderer/src/agent/agentDirectory';
import { FACE_COLORS } from '../src/renderer/src/theme/tokens';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);

const def = (name: string, part: object = {}) => ({ name, description: name, tools: null, model: null, color: null, instructions: '', unimux: null, extra: {}, ...part }) as AgentDefinition;
const entryOf = (name: string, part: object = {}): AgentEntry => ({ agentRef: `unimux:${name}`, scope: 'unimux', editable: true, path: `C:\\${name}.md`, hash: '1', projectId: null, readByClaude: false, problems: [], def: def(name, part) }) as unknown as AgentEntry;
const view = (id: string, o: object = {}) => ({ id, displayName: id === 'claude' ? 'Claude Code' : 'Codex', status: 'connected', enabled: true, signedIn: true, agentReady: true, installMethods: [], runningSessions: 0, updatable: true, ...o });

let entries: AgentEntry[];
let providers: object[];
let skills: { name: string; enabled: boolean; text: string }[];
/** What the next writes answer before one goes through. */
let refusals: string[];
/** A write that has to wait. */
let gate: Promise<void> | null;
const listeners = new Map<string, Set<() => void>>();
const save = vi.fn(async (ref: string, written: AgentDefinition, _hash: string | null) => {
  await gate;
  const code = refusals.shift();
  if (code) return { ok: false, code };
  const entry = { ...entryOf(written.name), agentRef: ref, def: written };
  entries.push(entry);
  return { ok: true, entry };
});
const saveSkill = vi.fn(async (ref: string, _text: string, _hash: string | null) => ({ ok: true, entry: { skillRef: ref } }));

let React: any; let store: any; let ui: any; let pageStore: any; let parts: any[]; let mounted: Mounted;
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const field = (testId: string) => q(testId) as HTMLInputElement;
const click = (testId: string) => act(async () => { q(testId).click(); });
const written = () => save.mock.calls.at(-1)![1];
const uiNow = () => ui.useAgentUi.getState();
const settle = (check: () => void) => vi.waitFor(async () => { await act(async () => { await Promise.resolve(); }); check(); }, 10_000);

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
      catalog: { list: async () => [...entries], save },
      skills: {
        list: async () => skills.map(({ name, enabled }) => ({ skillRef: `user:${name}`, scope: 'user', projectId: null, name, description: '', path: '', hash: '1', enabled, readBy: [], mirrors: [], usedBy: [], problems: [] })),
        read: async (ref: string) => { const skill = skills.find(({ name }) => ref === `user:${name}`); return skill ? { ok: true, text: skill.text } : { ok: false, code: 'notFound' }; },
        save: saveSkill,
      },
      workflows: { list: async () => [] },
      providers: { list: async () => providers, secretNames: async () => [] },
      ledger: { costs: async () => ({}), report: async () => ({ toDay: '', series: [] }) },
      chat: { list: async () => [], visible: vi.fn(), models: async () => ({ source: 'static', models: [{ id: 'opus', label: 'Opus 5.6', efforts: ['low', 'high'], default: true }] }), channels: { list: async () => [] } },
      getUsage: async () => ({ providers: [] }),
      applyStateEdit: () => new Promise(() => undefined),
    },
  });
  React = await import('react');
  store = await load('store');
  await (await load('features')).loadFeatures();
  ui = await load('agent/agentUi');
  pageStore = await load('catalog/newAgentStore');
  parts = [(await load('agent/AgentList')).AgentList, (await load('agent/AgentMain')).AgentMain, (await load('ui/ContextMenu')).ContextMenuHost, (await load('ui/ConfirmDialog')).ConfirmHost];
  await load('catalog/NewAgentPage');
}, 120_000);

const open = async () => {
  await act(async () => { pageStore.openNewAgent('p'); });
  await settle(() => expect(q('agent-new-ready-organizer')).not.toBeNull());
};

beforeEach(async () => {
  entries = [];
  providers = [view('claude'), view('codex')];
  skills = [];
  refusals = [];
  gate = null;
  save.mockClear();
  saveSkill.mockClear();
  setCatalogAgents([]);
  ui.useAgentUi.setState({ visibleThreadId: null, draft: null, newAgentIn: null, selectedAgentRef: null, composerSeed: null });
  pageStore.clearNewAgent();
  store.setUi({ modal: null, install: null });
  store.update((s: any) => ({
    ...s,
    settings: { ...s.settings, language: 'pl', agentModeNoticeSeen: true, appMode: 'agent', agentMode: undefined, defaultProvider: undefined },
    projects: ['p', 'r'].map((id) => ({ ...s.projects[0], id, name: id, path: `C:\\${id}`, tabs: [], activeTabId: null, archive: [] })),
    activeProjectId: 'p',
  }));
  mounted = await mount(React.createElement('div', null, ...parts.map((part, i) => React.createElement(part, { key: i }))));
  await settle(() => expect(useDirectory.getState().builtin).toHaveLength(2));
});
afterEach(() => mounted.unmount());

describe('the page of a new agent', () => {
  it('stands in the place of the chat with the focus in the name, and the list shows the agent as it will be', async () => {
    await open();
    expect(document.activeElement).toBe(q('agent-new-name'));
    const first = () => document.querySelector('.agent-list [role="treeitem"]')!;
    const { form } = pageStore.useNewAgent.getState();
    // None of the built-in agents of the list has it.
    expect(['cat', 'robot']).not.toContain(form.face);
    expect([first().getAttribute('data-testid'), first().querySelector('[data-agent-icon]')!.getAttribute('data-agent-icon')]).toEqual(['list-making-agent', form.face]);
    await click('face-owl');
    await click('face-color-3');
    expect([field('agent-new-name').placeholder, first().getAttribute('aria-label')]).toEqual(['Sowa', 'Sowa']);
    await click('face-frog');
    expect(field('agent-new-name').placeholder).toBe('Żabka');
    await typeInto(field('agent-new-name'), 'Mój kolega');
    await typeInto(field('agent-new-purpose'), 'Pilnuje testów');
    expect(first().getAttribute('aria-label')).toBe('Mój kolega, Pilnuje testów');
    expect(pageStore.useNewAgent.getState().form).toMatchObject({ face: 'frog', color: FACE_COLORS[2] });
    // The words are for a screen reader only.
    expect([...document.querySelectorAll('h2')].filter((el) => el.textContent === 'Nowy agent').map((el) => el.className)).toEqual(['sr-only']);
    expect(await axeViolations(mounted.container)).toEqual([]);
  });

  it('makes an agent from an empty page and opens its empty chat', async () => {
    await open();
    await click('face-owl');
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft).toMatchObject({ agentRef: 'unimux:sowa', projectId: 'p' }));
    expect(save.mock.calls.map(([ref, , hash]) => [ref, hash])).toEqual([['unimux:sowa', null]]);
    expect(written()).toMatchObject({ description: 'Sowa', instructions: '', model: null, unimux: { displayName: 'Sowa', icon: 'owl', provider: 'claude', model: null, effort: null, permission: null } });
    expect([q('agent-new'), pageStore.useNewAgent.getState().form]).toEqual([null, null]);
    // The list has it before its files are read again, so its chat never says that it is gone.
    expect(useDirectory.getState().all.find((a) => a.agentRef === 'unimux:sowa')).toMatchObject({ name: 'Sowa', face: 'owl', ready: true });
    expect(store.getUi().toasts ?? []).toEqual([]);
  });

  it('gives the next one without a name a number', async () => {
    entries = [entryOf('sowa', { unimux: { displayName: 'Sowa', icon: 'owl' } })];
    await act(async () => { for (const cb of listeners.get('catalog:changed') ?? []) cb(); });
    await settle(() => expect(useDirectory.getState().catalog).toHaveLength(1));
    await open();
    await click('face-owl');
    expect(field('agent-new-name').placeholder).toBe('Sowa 2');
    await click('agent-new-create');
    await settle(() => expect(save.mock.calls.map(([ref]) => ref)).toEqual(['unimux:sowa-2']));
  });

  it('tries the next name when another file took it meanwhile', async () => {
    refusals = ['exists', 'exists'];
    await open();
    await typeInto(field('agent-new-name'), 'reviewer');
    await press(q('agent-new-name'), 'Enter', { ctrlKey: true, code: 'Enter' });
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:reviewer-3'));
    expect(save.mock.calls.map(([ref]) => ref)).toEqual(['unimux:reviewer', 'unimux:reviewer-2', 'unimux:reviewer-3']);
  });

  it('says once what went wrong, keeps everything and works on the next try', async () => {
    refusals = ['io'];
    await open();
    await typeInto(field('agent-new-name'), 'reviewer');
    await typeInto(field('agent-new-purpose'), 'Sprawdza zmiany');
    await click('agent-new-create');
    await settle(() => expect(q('agent-new-failure').textContent).toBe('Nie udało się odczytać ani zapisać pliku agenta.'));
    expect([field('agent-new-name').value, field('agent-new-purpose').value]).toEqual(['reviewer', 'Sprawdza zmiany']);
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:reviewer'));
    expect(written()).toMatchObject({ description: 'Sprawdza zmiany', instructions: 'Sprawdza zmiany' });
  });

  it('is read only while the agent is made, and does not take the user back from where they went', async () => {
    let let_go = () => {};
    gate = new Promise((resolve) => { let_go = resolve; });
    await open();
    await click('agent-new-create');
    expect([field('agent-new-name').readOnly, q('agent-new-create').getAttribute('aria-busy'), field('face-picker').closest('[inert]') !== null]).toEqual([true, 'true', true]);
    await press(q('agent-new-name'), 'Escape');
    await click('agent-new-create');
    expect(q('agent-new')).not.toBeNull();
    await act(async () => { ui.openDraft('builtin:codex', 'p'); });
    await act(async () => { let_go(); });
    await settle(() => expect(entries).toHaveLength(1));
    expect([save.mock.calls.length, uiNow().draft.agentRef, pageStore.useNewAgent.getState().form]).toEqual([1, 'builtin:codex', null]);
  });

  it('goes back with Escape and keeps what was typed until an agent is made', async () => {
    await act(async () => { ui.openDraft('builtin:codex', 'p'); });
    await open();
    await typeInto(field('agent-new-purpose'), 'coś');
    await press(q('agent-new-purpose'), 'Escape');
    expect([q('agent-new'), q('list-making-agent'), uiNow().draft.agentRef]).toEqual([null, null, 'builtin:codex']);
    await open();
    expect(field('agent-new-purpose').value).toBe('coś');
    // Another project is another place: the page closes there.
    await act(async () => { store.update((s: any) => ({ ...s, activeProjectId: 'r' })); });
    await act(async () => { ui.followProject('r'); });
    expect([uiNow().newAgentIn, q('agent-new')]).toEqual([null, null]);
  });

  it('writes the model once the user chose one', async () => {
    await open();
    await click('agent-new-model');
    await settle(() => expect(document.querySelector('.model-picker [role="option"]')).not.toBeNull());
    await act(async () => { (document.querySelector('.model-picker [role="option"]') as HTMLElement).click(); });
    expect(pageStore.useNewAgent.getState().form.model).toMatchObject({ provider: 'claude', model: 'opus' });
    await click('agent-new-create');
    await settle(() => expect(written()).toMatchObject({ model: 'opus', unimux: { provider: 'claude' } }));
  });

  it('asks before it gives full access, and writes no level nobody chose', async () => {
    await open();
    expect(q('agent-new-permission')).toBeNull();
    await click('agent-new-more-toggle');
    expect(q('agent-new-permission-ask').getAttribute('aria-checked')).toBe('true');
    await click('agent-new-permission-full');
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]')!;
    expect(dialog.textContent).toContain('Pełny dostęp pozwala agentowi');
    await act(async () => { [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Anuluj')!.click(); });
    expect(pageStore.useNewAgent.getState().form.permission).toBeNull();
    await click('agent-new-permission-auto');
    await typeInto(field('agent-new-instructions'), 'Uruchom testy.');
    await typeInto(field('agent-new-purpose'), 'Pilnuje testów');
    await click('agent-new-create');
    await settle(() => expect(written()).toMatchObject({ description: 'Pilnuje testów', instructions: 'Uruchom testy.', unimux: { permission: 'auto' } }));
  });

  it('offers eight ready agents; one fills the page, says which skills come with it, and can be taken away again', async () => {
    await open();
    expect(document.querySelectorAll('[data-testid^="agent-new-ready-"]')).toHaveLength(8);
    expect(q('agent-new-brings')).toBeNull();
    await click('agent-new-ready-code-reviewer');
    expect([field('agent-new-name').value, field('agent-new-purpose').value]).toEqual(['Recenzent kodu', 'Znajduje prawdziwe problemy w zmianach']);
    expect(q('agent-new-base').textContent).toBe('Na podstawie: Recenzent kodu');
    expect(q('agent-new-brings').textContent).toBe('Doda też umiejętności: Metoda przeglądu kodu');
    await act(async () => { q('agent-new-base').querySelector('button')!.click(); });
    expect([field('agent-new-name').value, q('agent-new-brings'), q('agent-new-base')]).toEqual(['', null, null]);
    await click('agent-new-ready-code-reviewer');
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:recenzent-kodu'));
    expect(saveSkill.mock.calls.map(([ref, , hash]) => [ref, hash])).toEqual([['user:code-review-method', null]]);
    expect(written().unimux).toMatchObject({ skills: ['code-review-method'], permission: 'ask' });
    // Whoever has it is not offered it again.
    await open();
    expect(q('agent-new-ready-code-reviewer')).toBeNull();
  });

  it('writes no skill the user has under that name, and says nothing about it', async () => {
    skills = [{ name: 'code-review-method', enabled: true, text: 'mine' }];
    await open();
    await click('agent-new-ready-code-reviewer');
    expect(q('agent-new-brings')).toBeNull();
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:recenzent-kodu'));
    expect(saveSkill).not.toHaveBeenCalled();
  });

  it('makes no agent that would name a skill that was not written, and writes the rest on the next try', async () => {
    await open();
    await click('agent-new-ready-release-assistant');
    saveSkill.mockImplementationOnce(async (ref: string) => ({ ok: true, entry: { skillRef: ref } })).mockImplementationOnce(async () => ({ ok: false, code: 'io' }) as never);
    await click('agent-new-create');
    await settle(() => expect(q('agent-new-failure')).not.toBeNull());
    expect([save.mock.calls.length, saveSkill.mock.calls.map(([ref]) => ref)]).toEqual([0, ['user:release-checklist', 'user:commit-message']]);
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:asystent-wydania'));
  });

  it('offers to sign in when no provider can work, and still makes the agent', async () => {
    await mounted.unmount();
    providers = [view('claude', { signedIn: false }), view('codex', { signedIn: false })];
    mounted = await mount(React.createElement('div', null, ...parts.map((part, i) => React.createElement(part, { key: i }))));
    await settle(() => expect(q('no-agent-ready')).not.toBeNull());
    await open();
    expect(q('agent-new-model')).toBeNull();
    expect(q('agent-new-sign-in').textContent).toContain('Zaloguj się');
    await click('agent-new-sign-in');
    expect(store.getUi().modal).toMatchObject({ kind: 'auth', provider: 'claude' });
    await click('agent-new-create');
    await settle(() => expect(save).toHaveBeenCalledOnce());
  });

  it('starts from the menu of the list and from the row for the first agent', async () => {
    await settle(() => expect(q('list-first-agent')).not.toBeNull());
    await click('list-first-agent');
    await settle(() => expect(q('agent-new-name')).not.toBeNull());
    expect(q('list-first-agent')).toBeNull();
  });
});
