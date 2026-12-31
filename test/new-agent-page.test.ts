// @vitest-environment jsdom
// The page of a new agent: what it shows, what it writes and where it leads.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACE_COLORS } from '../src/shared/agentFaces';
import type { AgentDefinition, AgentEntry } from '../src/shared/catalog';
import { setCatalogAgents, useDirectory } from '../src/renderer/src/agent/agentDirectory';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);

const def = (name: string, part: object = {}) => ({ name, description: name, tools: null, model: null, color: null, instructions: '', unimux: null, extra: {}, ...part }) as AgentDefinition;
const entryOf = (name: string, part: object = {}): AgentEntry => ({ agentRef: `unimux:${name}`, scope: 'unimux', editable: true, path: `C:\\${name}.md`, hash: '1', projectId: null, readByClaude: false, problems: [], def: def(name, part) }) as unknown as AgentEntry;
const view = (id: string, o: object = {}) => ({ id, displayName: id === 'claude' ? 'Claude Code' : 'Codex', status: 'connected', enabled: true, signedIn: true, agentReady: true, runningSessions: 0, updatable: true, ...o });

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

let toastRows: any; let clearToasts: any; let React: any; let store: any; let ui: any; let pageStore: any; let parts: any[]; let mounted: Mounted;
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const field = (testId: string) => q(testId) as HTMLInputElement;
const click = (testId: string) => act(async () => { q(testId).click(); });
const written = () => save.mock.calls.at(-1)![1];
const uiNow = () => ui.useAgentUi.getState();
const toasts = () => toastRows().map((row: { text: string }) => row.text);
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
  ({ toastRows, clearToasts } = await load('ui/Toast'));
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

/** Lets a write wait until the returned function is called. */
const holdWrites = () => {
  let release = () => {};
  gate = new Promise((resolve) => { release = resolve; });
  return () => act(async () => { release(); });
};
const press2 = (el: Element) => act(async () => { (el as HTMLElement).click(); });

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
  clearToasts();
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

describe('an app without agents', () => {
  it('shows nobody in the list and offers ready agents, one of the user or a chat without any', async () => {
    await settle(() => expect(q('no-agents-yet')).not.toBeNull());
    await settle(() => expect(q('agent-list-empty').textContent).toBe('Tu pojawią się Twoi agenci.'));
    expect(document.querySelectorAll('.agent-list [role="treeitem"]')).toHaveLength(0);
    expect([...q('no-agents-yet').querySelectorAll('.no-agents__cards button')].map((el) => el.getAttribute('data-testid'))).toEqual(['no-agents-team-lead', 'no-agents-code-reviewer', 'no-agents-page-builder', 'no-agents-writing-helper']);
    expect(await axeViolations(q('no-agents-yet'))).toEqual([]);
    await click('no-agents-new');
    await settle(() => expect(q('agent-new')).not.toBeNull());
  });

  it('adds a ready agent with one click and opens its chat; a refusal is said and changes nothing', async () => {
    await settle(() => expect(q('no-agents-yet')).not.toBeNull());
    refusals = ['io'];
    await click('no-agents-writing-helper');
    await settle(() => expect(toastRows()).toHaveLength(1));
    expect([uiNow().draft, q('no-agents-yet') !== null]).toEqual([null, true]);
    await click('no-agents-writing-helper');
    await settle(() => expect(uiNow().draft).toMatchObject({ projectId: 'p' }));
    expect(written()).toMatchObject({ unimux: { from: 'writing-helper' } });
    expect(q('no-agents-yet')).toBeNull();
  });

  it('starts a chat without an agent: at once with the only provider that can work, else after a choice', async () => {
    await settle(() => expect(q('no-agents-yet')).not.toBeNull());
    await click('no-agents-chat');
    await settle(() => expect(q('list-new-chat-builtin-codex')).not.toBeNull());
    await click('list-new-chat-builtin-codex');
    expect(uiNow().draft).toMatchObject({ agentRef: 'builtin:codex' });
    await act(async () => { ui.useAgentUi.setState({ draft: null }); });
    providers = [view('claude'), view('codex', { signedIn: false })];
    await settle(() => expect(q('no-agents-yet')).not.toBeNull());
    await click('no-agents-chat');
    await settle(() => expect(uiNow().draft).toMatchObject({ agentRef: 'builtin:claude' }));
  });
});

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
    expect([field('agent-new-name').placeholder, first().getAttribute('aria-label')]).toEqual(['Ośmiorniczka', 'Ośmiorniczka']);
    await click('face-frog');
    expect(field('agent-new-name').placeholder).toBe('Gwiazdka');
    await typeInto(field('agent-new-name'), 'Mój kolega');
    await typeInto(field('agent-new-purpose'), 'Pilnuje testów');
    expect(first().getAttribute('aria-label')).toBe('Mój kolega, Pilnuje testów');
    expect(pageStore.useNewAgent.getState().form).toMatchObject({ face: 'frog', color: FACE_COLORS[2] });
    // It says what is made here, once.
    expect([...document.querySelectorAll('h2')].filter((el) => el.textContent === 'Nowy agent').map((el) => el.className)).toEqual(['ui-page__title']);
    expect(await axeViolations(mounted.container)).toEqual([]);
  });

  it('makes an agent from an empty page and opens its empty chat', async () => {
    await open();
    await click('face-owl');
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft).toMatchObject({ agentRef: 'unimux:osmiorniczka', projectId: 'p' }));
    expect(save.mock.calls.map(([ref, , hash]) => [ref, hash])).toEqual([['unimux:osmiorniczka', null]]);
    expect(written()).toMatchObject({ description: 'Ośmiorniczka', instructions: '', model: null, unimux: { from: 'face', displayName: 'Ośmiorniczka', icon: 'owl', provider: 'claude', model: null, effort: null, permission: null } });
    expect([q('agent-new'), pageStore.useNewAgent.getState().form]).toEqual([null, null]);
    // The list has it before its files are read again, so its chat never says that it is gone.
    expect(useDirectory.getState().all.find((a) => a.agentRef === 'unimux:osmiorniczka')).toMatchObject({ name: 'Ośmiorniczka', face: 'owl', ready: true });
    expect(store.getUi().toasts ?? []).toEqual([]);
  });

  it('says what a ready agent filled in in the language the app has now, also while the page is closed', async () => {
    const speak = (language: string) => act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, language } })); });
    const form = () => pageStore.useNewAgent.getState().form;
    await open();
    await click('agent-new-ready-organizer');
    expect(field('agent-new-name').value).toBe('Organizator');
    await speak('en');
    await settle(() => expect(field('agent-new-name').value).toBe('Organizer'));
    const english = form().purpose;
    await typeInto(field('agent-new-purpose'), 'Plans my week');
    await act(async () => { ui.useAgentUi.setState({ newAgentIn: null }); });
    expect(q('agent-new')).toBeNull();
    await speak('pl');
    await settle(() => expect(form().name).toBe('Organizator'));
    expect([form().purpose, form().base.purpose === english]).toEqual(['Plans my week', false]);
    await act(async () => { pageStore.openNewAgent('p'); });
    await settle(() => expect(q('agent-new-create')).not.toBeNull());
    await click('agent-new-create');
    await settle(() => expect(save).toHaveBeenCalledTimes(1));
    expect(written().unimux).toMatchObject({ from: 'organizer', displayName: 'Organizator' });
    expect(written().description).toBe('Plans my week');
  });

  it('gives the next one without a name a number', async () => {
    entries = [entryOf('osmiorniczka', { unimux: { displayName: 'Ośmiorniczka', icon: 'owl' } })];
    await act(async () => { for (const cb of listeners.get('catalog:changed') ?? []) cb(); });
    await settle(() => expect(useDirectory.getState().catalog).toHaveLength(1));
    await open();
    await click('face-owl');
    expect(field('agent-new-name').placeholder).toBe('Ośmiorniczka 2');
    await click('agent-new-create');
    await settle(() => expect(save.mock.calls.map(([ref]) => ref)).toEqual(['unimux:osmiorniczka-2']));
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

  it('stays busy for whoever leaves it and comes back, writes one agent and then opens its chat', async () => {
    const release = holdWrites();
    await open();
    await typeInto(field('agent-new-purpose'), 'Pilnuje testów');
    await click('agent-new-create');
    await act(async () => { ui.openDraft('builtin:codex', 'p'); });
    await open();
    expect([field('agent-new-name').readOnly, field('agent-new-purpose').value, q('agent-new-create').getAttribute('aria-busy')]).toEqual([true, 'Pilnuje testów', 'true']);
    await click('agent-new-create');
    await press(q('agent-new-name'), 'Escape');
    expect(q('agent-new')).not.toBeNull();
    await release();
    await settle(() => expect(uiNow().draft?.agentRef).toMatch(/^unimux:/));
    expect([save.mock.calls.length, pageStore.useNewAgent.getState()]).toEqual([1, { form: null, isMaking: false, failure: null, isAsked: false }]);
  });

  it('begins anew in another project once the agent of the first one is made', async () => {
    const release = holdWrites();
    await open();
    await typeInto(field('agent-new-purpose'), 'Pilnuje testów');
    await click('agent-new-create');
    await act(async () => { store.update((s: any) => ({ ...s, activeProjectId: 'r' })); ui.followProject('r'); });
    await act(async () => { pageStore.openNewAgent('r'); });
    await settle(() => expect(q('agent-new-name')).not.toBeNull());
    await release();
    await settle(() => expect(entries).toHaveLength(1));
    await settle(() => expect(field('agent-new-purpose').value).toBe(''));
    expect([uiNow().newAgentIn, uiNow().draft, field('agent-new-name').readOnly, q('list-making-agent') !== null]).toEqual(['r', null, false, true]);
  });

  it('tells whoever went away that nothing was made, and says it on the page too', async () => {
    const release = holdWrites();
    refusals = ['io'];
    await open();
    await typeInto(field('agent-new-name'), 'reviewer');
    await click('agent-new-create');
    await act(async () => { ui.openDraft('builtin:codex', 'p'); });
    await release();
    await settle(() => expect(toasts()).toEqual(['Nie utworzono agenta reviewer. Nie udało się odczytać ani zapisać pliku agenta.']));
    await open();
    expect([field('agent-new-name').value, q('agent-new-failure').textContent]).toEqual(['reviewer', 'Nie udało się odczytać ani zapisać pliku agenta.']);
    // Whoever sees the page reads it there.
    refusals = ['io'];
    await click('agent-new-create');
    await settle(() => expect(refusals).toEqual([]));
    await settle(() => expect(q('agent-new-failure')).not.toBeNull());
    expect(toasts()).toHaveLength(1);
  });

  it('starts with the model it shows, not with one the user chose for an agent that had the name before', async () => {
    const { choiceOfDraft } = ui;
    store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { lastChoice: { 'unimux:osmiorniczka': { provider: 'claude', model: 'haiku', effort: null, at: 1, base: { model: null, effort: null } } } } } }));
    await open();
    await click('face-owl');
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:osmiorniczka'));
    expect(choiceOfDraft(uiNow().draft)).toMatchObject({ model: null, effort: null });
  });

  it('listens to Escape wherever the user clicked on it, and has a button to close it', async () => {
    await act(async () => { ui.openDraft('builtin:codex', 'p'); });
    await open();
    const page = document.querySelector<HTMLElement>('.new-agent-page')!;
    // A click beside the fields gives the page itself the focus.
    expect(page.tabIndex).toBe(-1);
    await act(async () => { page.focus(); });
    await press(page, 'Escape');
    expect(q('agent-new')).toBeNull();
    await open();
    await click('agent-new-close');
    expect([q('agent-new'), uiNow().draft.agentRef]).toEqual([null, 'builtin:codex']);
  });

  it('keeps the focus when the chip under it goes: on the card, or on the page', async () => {
    await open();
    await click('agent-new-ready-code-reviewer');
    const cross = () => q('agent-new-base').querySelector('button')!;
    await act(async () => { cross().focus(); });
    await press2(cross());
    expect(document.activeElement).toBe(q('agent-new-ready-code-reviewer'));
    await click('agent-new-ready-code-reviewer');
    await click('agent-new-more-toggle');
    const skill = q('agent-new-skills').querySelector('button')!;
    await act(async () => { skill.focus(); });
    await press2(skill);
    expect(document.activeElement).toBe(document.querySelector('.new-agent-page'));
    await press(document.activeElement!, 'Escape');
    expect(q('agent-new')).toBeNull();
  });

  it('shows what stands under "more" when it opens again, and asks for full access again', async () => {
    await open();
    await click('agent-new-more-toggle');
    await click('agent-new-permission-full');
    await press2(document.querySelector('[role="alertdialog"], [role="dialog"]')!.querySelector('[data-testid="confirm-ok"]')!);
    await typeInto(field('agent-new-instructions'), 'Uruchom testy.');
    expect(pageStore.useNewAgent.getState().form.permission).toBe('full');
    expect(q('agent-new-full')).toBeNull();
    // Folded by hand the level stays in sight.
    await click('agent-new-more-toggle');
    expect(q('agent-new-full').textContent).toBe('Pełny dostęp');
    await act(async () => { ui.openDraft('builtin:codex', 'p'); });
    await open();
    expect(field('agent-new-instructions').value).toBe('Uruchom testy.');
    expect(q('agent-new-permission-auto').getAttribute('aria-checked')).toBe('true');
    await click('agent-new-create');
    await settle(() => expect(written()).toMatchObject({ instructions: 'Uruchom testy.', unimux: { permission: null } }));
  });

  it('is the first row of the whole list, whatever the list showed before', async () => {
    entries = [entryOf('tester', { unimux: {} })];
    await act(async () => { listeners.get('catalog:changed')?.forEach((cb) => cb()); });
    await settle(() => expect(q('list-tab-unread')).not.toBeNull());
    const search = () => q('agent-search').querySelector('input')!;
    await click('list-tab-unread');
    await typeInto(search(), 'nic');
    const scroll = document.querySelector('.agent-list__scroll')!;
    scroll.scrollTop = 500;
    await open();
    expect([q('list-making-agent') !== null, q('list-tab-all').getAttribute('aria-selected'), search().value, scroll.scrollTop]).toEqual([true, 'true', '', 0]);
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
    expect(q('agent-new-permission-auto').getAttribute('aria-checked')).toBe('true');
    await click('agent-new-permission-full');
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]')!;
    expect(dialog.textContent).toContain('Pełny dostęp pozwala agentowi');
    await act(async () => { [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Anuluj')!.click(); });
    expect(pageStore.useNewAgent.getState().form.permission).toBeNull();
    await click('agent-new-permission-ask');
    await typeInto(field('agent-new-instructions'), 'Uruchom testy.');
    await typeInto(field('agent-new-purpose'), 'Pilnuje testów');
    await click('agent-new-create');
    await settle(() => expect(written()).toMatchObject({ description: 'Pilnuje testów', instructions: 'Uruchom testy.', unimux: { permission: 'ask' } }));
  });

  it('offers six ready agents of different kinds; one fills the page, says which skills come with it, and can be taken away again', async () => {
    await open();
    const offered = () => [...document.querySelectorAll('[data-testid^="agent-new-ready-"]')].map((el) => el.getAttribute('data-testid')!.slice('agent-new-ready-'.length));
    expect(offered()).toEqual(['team-lead', 'code-reviewer', 'page-builder', 'writing-helper', 'bug-hunter', 'organizer']);
    expect(q('agent-new-brings')).toBeNull();
    await click('agent-new-ready-code-reviewer');
    expect([field('agent-new-name').value, field('agent-new-purpose').value]).toEqual(['Recenzent kodu', 'Znajduje prawdziwe problemy w zmianach']);
    expect(q('agent-new-base').textContent).toBe('Na podstawie: Recenzent kodu');
    expect(q('agent-new-brings').textContent).toBe('Doda też umiejętności: Metoda przeglądu kodu');
    // The same skill has one name on the page.
    await click('agent-new-more-toggle');
    expect([q('agent-new-skills').textContent, q('agent-new-skills').querySelector('button')!.getAttribute('aria-label')]).toEqual(['Metoda przeglądu kodu', 'Usuń: Metoda przeglądu kodu']);
    await act(async () => { q('agent-new-base').querySelector('button')!.click(); });
    expect([field('agent-new-name').value, q('agent-new-brings'), q('agent-new-base')]).toEqual(['', null, null]);
    await click('agent-new-ready-code-reviewer');
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:recenzent-kodu'));
    expect(saveSkill.mock.calls.map(([ref, , hash]) => [ref, hash])).toEqual([['user:code-review-method', null]]);
    expect(written().unimux).toMatchObject({ skills: ['code-review-method'], permission: null });
    // Whoever has it is not offered it again.
    await open();
    expect(offered()).toEqual(['team-lead', 'page-builder', 'writing-helper', 'bug-hunter', 'organizer', 'researcher']);
    // Also when its words were changed since.
    entries = entries.map((entry) => ({ ...entry, def: { ...entry.def, instructions: 'Po mojemu.' } }));
    await act(async () => { for (const cb of [...listeners.get('catalog:changed') ?? []]) cb(); });
    expect(q('agent-new-ready-code-reviewer')).toBeNull();
  });

  it('leads to all of them, and keeps the one chosen there among the six', async () => {
    await open();
    await click('agent-new-all');
    const { useReadyTab } = await load('catalog/views');
    let tab = '';
    const probe = await mount(React.createElement(() => { tab = useReadyTab(); return null; }));
    expect([store.getUi().railView, tab]).toEqual(['skills', 'agents']);
    await probe.unmount();
    const { withBase } = await load('catalog/newAgent');
    const { STARTER_AGENTS } = await load('starterGallery/content/agents');
    await act(async () => {
      store.setUi({ railView: null });
      pageStore.changeNewAgent(withBase(pageStore.useNewAgent.getState().form, STARTER_AGENTS.find((item: any) => item.id === 'teacher'), 'pl'));
    });
    const last = [...document.querySelectorAll('[data-testid^="agent-new-ready-"]')].at(-1)!;
    expect([last.getAttribute('data-testid'), last.getAttribute('aria-pressed') ?? last.getAttribute('aria-current')]).toEqual(['agent-new-ready-teacher', 'true']);
  });

  it('writes no skill the user has under that name, and says nothing about it', async () => {
    skills = [{ name: 'code-review-method', enabled: true, text: 'mine' }];
    await open();
    await click('agent-new-ready-code-reviewer');
    expect(q('agent-new-brings')).toBeNull();
    await click('agent-new-more-toggle');
    expect(q('agent-new-skills').textContent).toContain('code-review-method');
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:recenzent-kodu'));
    expect(saveSkill).not.toHaveBeenCalled();
  });

  it('makes no agent that would name a skill that was not written, and writes the rest on the next try', async () => {
    await open();
    await click('agent-new-ready-bug-hunter');
    saveSkill.mockImplementationOnce(async (ref: string) => ({ ok: true, entry: { skillRef: ref } })).mockImplementationOnce(async () => ({ ok: false, code: 'io' }) as never);
    await click('agent-new-create');
    await settle(() => expect(q('agent-new-failure')).not.toBeNull());
    expect([save.mock.calls.length, saveSkill.mock.calls.map(([ref]) => ref)]).toEqual([0, ['user:find-the-cause', 'user:bug-report']]);
    await click('agent-new-create');
    await settle(() => expect(uiNow().draft?.agentRef).toBe('unimux:tropiciel-bledow'));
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

  it('starts from the button over the list, ready to be typed in', async () => {
    await click('list-new-agent');
    await settle(() => expect(document.activeElement).toBe(q('agent-new-name')));
  });

  it('puts a panel away that lies over it when it is asked for', async () => {
    const { frameNow, openRight, hideRight, useRightPanel } = await load('shell/rightPanelStore');
    const { available } = useRightPanel.getState();
    await open();
    await act(async () => { useRightPanel.setState({ available: 760 }); openRight('git'); });
    expect(frameNow().over).toBe(true);
    await click('list-new-agent');
    await settle(() => expect([frameNow().over, document.activeElement]).toEqual([false, q('agent-new-name')]));
    await act(async () => { hideRight(); useRightPanel.setState({ available }); });
  });

  it('is in front with the focus in its name whenever it is asked for again', async () => {
    const { useFrame } = await load('shell/rightPanelStore');
    const { useFileStore } = await load('files');
    const { askNewAgent } = await load('agent/wantedNewChat');
    const [List, Main] = parts;
    // As in App.tsx: the chat area is not displayed behind a file, and there nothing takes the focus.
    const Front = () => React.createElement('div', { style: { display: useFrame((f: any) => f.surface) === 'agent' ? 'flex' : 'none' } }, React.createElement(Main));
    const focus = HTMLElement.prototype.focus;
    const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) { if (!this.closest('[style*="none"]')) focus.call(this, options); });
    await mounted.unmount();
    mounted = await mount(React.createElement('div', null, React.createElement(List), React.createElement(Front)));
    await open();
    expect(document.activeElement).toBe(q('agent-new-name'));
    const file = { id: 'f', kind: 'file', name: 'f', path: 'C:\\p\\f', projectId: 'p' };
    for (const ask of [() => q('list-new-agent').click(), () => q('list-making-agent').click(), askNewAgent]) {
      await act(async () => useFileStore.setState({ documents: [file], activeFileId: 'f' }));
      expect(q('agent-new-name').closest('[style*="none"]')).not.toBeNull();
      q('list-new-agent').focus();
      await act(async () => { ask(); });
      await settle(() => expect(document.activeElement).toBe(q('agent-new-name')));
      // The same while it is in front already.
      q('list-new-agent').focus();
      await act(async () => { ask(); });
      await settle(() => expect(document.activeElement).toBe(q('agent-new-name')));
    }
    useFileStore.setState({ documents: [], activeFileId: null });
    spy.mockRestore();
  });

  it('keeps the button that makes the agent in the form, after "more", and shows why it failed', async () => {
    await open();
    await click('agent-new-more-toggle');
    expect(document.getElementById('agent-new-more')!.compareDocumentPosition(q('agent-new-create')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    refusals = ['io'];
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    await click('agent-new-create');
    await settle(() => expect(q('agent-new-failure')).not.toBeNull());
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(q('agent-new-failure'));
  });
});
