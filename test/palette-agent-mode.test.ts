// @vitest-environment jsdom
// The command palette and what 1.3.0 added to it: the pages of the rail, chat threads, new threads and settings.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const flags = vi.hoisted(() => ({ on: {} as Record<string, boolean> }));
vi.mock('../src/renderer/src/features', () => ({
  featureOn: (id: string) => flags.on[id] === true, useFeature: (id: string) => flags.on[id] === true,
  featureFlags: () => flags.on, useFeatureFlags: () => flags.on, loadFeatures: async () => undefined,
}));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));
const loaded = vi.hoisted(() => ({ more: 0, chat: 0 }));
/** What the window knows when the palette opens and what it reads then, where a test says so. */
const late = vi.hoisted(() => ({ known: null as object | null, read: null as Promise<unknown> | null }));
vi.mock('../src/renderer/src/components/paletteMore', async (original) => {
  loaded.more++;
  const real = await original<any>();
  return { ...real, knownSources: () => late.known ?? real.knownSources(), readThreads: () => late.read ?? real.readThreads() };
});
vi.mock('../src/renderer/src/agent/agentUi', async (original) => { loaded.chat++; return original(); });

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let threads: any; let CommandPalette: any;
let mounted: Mounted | null = null;

const thread = (id: string, title: string, more: object = {}) => ({
  id, projectId: 'p', title, agentRef: 'unimux:tester', provider: 'claude', model: null, permission: 'ask', cwd: 'C:/p', status: 'idle',
  archived: false, createdAt: 1, updatedAt: 1, tokens: 0, unread: 0, needsYou: false, ...more,
});
const chatList = vi.fn(async () => [
  thread('login', 'Napraw logowanie', { updatedAt: 9, unseenFailure: 'provider' }), thread('ask', 'Zbuduj raport', { needsYou: true }), thread('new', ''),
  thread('gone', 'Napraw stare', { projectId: 'removed' }), thread('old', 'Napraw archiwum', { archived: true }),
  ...Array.from({ length: 12 }, (_, n) => thread(`many${n}`, `Porządki ${n}`)),
]);
const READY = [
  { id: 'claude', displayName: 'Claude', enabled: true, agentReady: true }, { id: 'codex', displayName: 'Codex', enabled: true, agentReady: false },
];
const providers = vi.fn(async () => READY);
const entry = (name: string, more: object = {}) => ({
  agentRef: `unimux:${name}`, scope: 'unimux', projectId: null, path: 'x', hash: 'h', problems: [], editable: true, readByClaude: false,
  def: { name, description: '', instructions: '', extra: {}, unimux: { provider: 'claude' } }, ...more,
});
const catalog = vi.fn(async () => [entry('tester'), entry('zepsuty', { editable: false })]);

beforeAll(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, listSessions: async () => [], getUsage: async () => ({ providers: [] }),
    chat: { list: chatList, models: async () => ({ source: 'none', models: [] }), visible: async () => undefined, read: () => new Promise(() => undefined) }, providers: { list: providers }, catalog: { list: catalog },
    loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  threads = await load('agent/threadIndex');
  ({ CommandPalette } = await load('components/CommandPalette'));
}, 60000);

const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((done) => { setTimeout(done, 5); }); });
const input = () => document.querySelector('[data-testid="palette-input"]') as HTMLInputElement;
const rows = () => [...document.querySelectorAll('[data-testid="palette-item"]')];
const titles = () => rows().map((el) => el.querySelector('[data-testid="palette-item-title"]')!.textContent);
const row = (title: string) => rows()[titles().indexOf(title)];
const mode = () => store.getS().settings.appMode;
const open = async (appMode = 'cli') => {
  await act(async () => store.update((s: any) => ({
    ...s, activeProjectId: 'p', projects: [{ id: 'p', name: 'Alfa', path: 'C:/p', color: '#3b82f6', tabs: [], archive: [], activeTabId: null }],
    settings: { ...s.settings, language: 'pl', appMode },
  })));
  mounted = await mount(h(CommandPalette));
  await act(async () => { store.setUi({ palette: true, railView: null, settingsActive: false, settingsSection: null }); });
};
const search = async (text: string) => { await typeInto(input(), text); await settle(); };

beforeEach(() => { late.known = late.read = null; flags.on = { agentMode: true, dashboard: true, usageLedger: true, library: true }; });
afterEach(async () => {
  await act(async () => { store.setUi({ palette: false }); });
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

describe('the palette in 1.3.0', () => {
  // First: nothing may have loaded what it counts.
  it('loads and asks for nothing while it only opens in CLI mode, and never the chat', async () => {
    await open();
    await settle();
    expect(titles()[0]).toBe('Nowy projekt…');
    expect([loaded.more, chatList.mock.calls.length, providers.mock.calls.length, catalog.mock.calls.length]).toEqual([0, 0, 0, 0]);
    expect(titles()).not.toContain('Język aplikacji');
    await search('napraw');
    // The first import of the file takes its time.
    await vi.waitFor(async () => { await settle(); expect(titles()).toContain('Napraw logowanie'); }, 20000);
    expect([loaded.more, chatList.mock.calls.length, loaded.chat]).toEqual([1, 1, 0]);
  }, 30000);

  it('offers the way to the next waiting cell only while there is one', async () => {
    const next = 'Następna komórka, która czeka na Ciebie';
    await open();
    await search('czeka na ciebie');
    expect(titles()).not.toContain(next);
    await act(async () => { store.setUi({ palette: false }); });
    await mounted!.unmount();
    const cell = { id: 'c1', profileId: 'claude', cwd: 'C:/p' };
    const show = (isMuted: boolean) => act(async () => {
      store.update((s: any) => ({ ...s, projects: [{ ...s.projects[0], tabs: [{ id: 't', name: 'Siatka', cells: [{ ...cell, ...(isMuted && { muted: true }) }], layout: { areas: [{ c: 1, r: 1, cs: 1, rs: 1 }], cols: [1], rows: [1] } }], activeTabId: 't' }] }));
      store.setUi({ waits: { c1: { kind: 'permission', since: 1 } }, palette: true });
    });
    for (const isMuted of [true, false]) {
      mounted = await mount(h(CommandPalette));
      await show(isMuted);
      await search('czeka na ciebie');
      expect(titles().includes(next)).toBe(!isMuted);
      await act(async () => { store.setUi({ palette: false }); });
      await mounted.unmount();
    }
    await act(async () => { store.setUi({ waits: {} }); });
  });

  it('finds a new project by the name of its button and by what the first screen calls it', async () => {
    await open();
    await search('nowy projekt');
    expect(titles()[0]).toBe('Nowy projekt…');
    await search('otwórz folder');
    expect(titles()).toContain('Nowy projekt…');
  });

  it('opens the page of a new agent from either mode', async () => {
    await open();
    await search('nowy agent');
    expect(titles()[0]).toBe('Nowy agent');
    await press(input(), 'Enter');
    const { useAgentUi } = await load('agent/chatUi');
    await vi.waitFor(() => expect([useAgentUi.getState().newAgentIn, mode()]).toEqual(['p', 'agent']), 20000);
    useAgentUi.setState({ newAgentIn: null });
  }, 30000);

  it('opens a page in the mode the user is in, and the list of the other mode in its own', async () => {
    await open();
    await search('harmon');
    // Under its old name too.
    expect(titles()[0]).toBe('Automatyzacje');
    await press(input(), 'Enter');
    expect([store.getUi().railView, mode(), store.getUi().palette]).toEqual(['workflows', 'cli', false]);
    await act(async () => { store.setUi({ palette: true }); });
    await search('umiejętności');
    expect(row('Umiejętności').textContent).not.toContain('W trybie');
    await press(input(), 'Enter');
    await vi.waitFor(() => expect([store.getUi().railView, mode()]).toEqual(['skills', 'cli']));
    await act(async () => { store.setUi({ palette: true }); });
    await search('agenci');
    expect(row('Agenci').textContent).toContain('W trybie Agent');
    await act(async () => { (row('Agenci') as HTMLElement).click(); });
    expect([store.getUi().railView, mode()]).toEqual([null, 'agent']);
  });

  it('names the tools of the rail panels and the others pages, the panels first', async () => {
    await open();
    await settle();
    const kinds = new Map<string, string[]>();
    let kind = '';
    for (const el of rows()) {
      kind = el.querySelector('[data-testid="palette-item-kind"]')!.textContent || kind;
      kinds.set(kind, [...(kinds.get(kind) ?? []), el.querySelector('[data-testid="palette-item-title"]')!.textContent!]);
    }
    expect(kinds.get('Panel')).toEqual(['Projekty', 'Agenci', 'Pliki', 'Monitor']);
    expect(kinds.get('Strona')).toEqual(['Pulpit', 'Użycie', 'Automatyzacje', 'Agenci i umiejętności', 'Umiejętności', 'Własne narzędzia']);
    expect([...kinds.keys()].indexOf('Panel')).toBeLessThan([...kinds.keys()].indexOf('Strona'));
  });

  it('opens a thread and an empty chat with an agent, and leaves out what cannot be opened', async () => {
    await open();
    await search('napraw');
    expect(titles().filter((t) => t!.startsWith('Napraw'))).toEqual(['Napraw logowanie']);
    expect(row('Napraw logowanie').textContent).toContain('tester · Alfa');
    await act(async () => { row('Napraw logowanie').querySelector<HTMLElement>('[role="option"]')!.click(); });
    await settle();
    const ui = await load('agent/agentUi');
    expect([ui.useAgentUi.getState().visibleThreadId, mode()]).toEqual(['login', 'agent']);
    await act(async () => { store.setUi({ palette: true }); });
    await search('nowy czat');
    // Codex is not ready and the file of the last one cannot be read.
    expect(titles().filter((t) => t!.startsWith('Nowy czat z: '))).toEqual(['Nowy czat z: Claude', 'Nowy czat z: tester']);
    await act(async () => { row('Nowy czat z: tester').querySelector<HTMLElement>('[role="option"]')!.click(); });
    await settle();
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, draft: { agentRef: 'unimux:tester', projectId: 'p' } });
  });

  it('sends a prompt of the Library to the chat in Agent mode, and says so', async () => {
    const { setLibraryChatTarget } = await load('library/chatTarget');
    const insert = vi.fn();
    setLibraryChatTarget({ threadId: 't', title: 'T', insert });
    const snippet = { id: 'sn', name: 'Przejrzyj zmiany', text: 'look\nat it', autoSend: false };
    await open('agent');
    await act(async () => { store.update((s: any) => ({ ...s, snippets: [snippet] })); });
    await search('przejrzyj');
    expect(row('Przejrzyj zmiany').textContent).toContain('Enter: do czatu');
    await press(input(), 'Enter');
    await settle();
    expect(insert.mock.calls).toEqual([['look\nat it', { send: false }]]);
    await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } })); store.setUi({ palette: true }); });
    await search('przejrzyj');
    expect(row('Przejrzyj zmiany').textContent).toContain('Enter: aktywna');
    await press(input(), 'Enter');
    await settle();
    expect(insert).toHaveBeenCalledOnce();
    setLibraryChatTarget(null);
    await act(async () => { store.update((s: any) => ({ ...s, snippets: [] })); });
  });

  it('shows an agent with its name and face, and tells two of one name apart', async () => {
    const named = (ref: string, scope: string, icon?: string) => ({ ...entry(ref), agentRef: `${scope === 'project' ? 'project:p' : scope}:${ref}`, scope,
      projectId: scope === 'project' ? 'p' : null, def: { ...entry(ref).def, unimux: { provider: 'claude', displayName: 'Recenzent', icon } } });
    catalog.mockResolvedValueOnce([named('tester', 'unimux', 'database'), named('rev-fast', 'project')] as any);
    await open();
    await search('napraw logowanie');
    expect(row('Napraw logowanie').textContent).toContain('Recenzent (tester, unimux) · Alfa');
    expect(row('Napraw logowanie').querySelector('.agent-avatar')!.getAttribute('data-agent-icon')).toBe('hedgehog');
    // As in the list and on the board, which know more of it than that it is there.
    expect(row('Napraw logowanie').querySelector('.agent-avatar')!.getAttribute('data-mood')).toBe('worried');
    await search('nowy czat');
    expect(titles().filter((t) => t!.startsWith('Nowy czat z: ')).sort()).toEqual(['Nowy czat z: Claude', 'Nowy czat z: Recenzent (rev-fast, Projekt)', 'Nowy czat z: Recenzent (tester, unimux)']);
  });

  it('opens a row of Settings, and a section of it', async () => {
    await open();
    await search('język');
    await press(input(), 'Enter');
    expect(store.getUi()).toMatchObject({ settingsActive: true, settingsSection: { section: 'general', row: 'language' } });
    await act(async () => { store.setUi({ palette: true }); });
    await search('limit 5 godz');
    const about = rows().map((el) => el.textContent).filter((t) => t!.startsWith('Limit 5 godzin'));
    expect(about).toEqual([expect.stringContaining('Dostawcy i konta · Przełączanie'), expect.stringContaining('Dostawcy i konta · Ostrzeżenia')]);
    await search('skróty');
    await press(input(), 'Enter');
    expect(store.getUi().settingsSection).toMatchObject({ section: 'shortcuts' });
  });

  it('leaves Settings for a row that shows something else, and stays for a dialog or a row of theirs', async () => {
    const pick = async (text: string, title: string) => {
      await act(async () => { store.setUi({ palette: true, settingsActive: true, railView: null, modal: null }); });
      await search(text);
      expect(titles()[0]).toBe(title);
      await press(input(), 'Enter');
      return store.getUi();
    };
    await open();
    expect(await pick('harmon', 'Automatyzacje')).toMatchObject({ settingsActive: false });
    expect(await pick('historia projektu', 'Historia projektu')).toMatchObject({ settingsActive: true, modal: { kind: 'history' } });
    expect(await pick('ustawienia', 'Ustawienia')).toMatchObject({ settingsActive: true });
    // The name is asked first: only a folder that is made leads to its panel.
    for (const [name, isMade] of [[null, false], ['Klienci', true]] as const) {
      expect(await pick('nowy folder', 'Nowy folder projektów')).toMatchObject({ settingsActive: true, dialog: { kind: 'prompt' } });
      await act(async () => { store.getUi().dialog.onSubmit(name); });
      expect([store.getUi().settingsActive, store.getS().projectFolders?.length ?? 0]).toEqual([!isMade, isMade ? 1 : 0]);
    }
    await act(async () => { store.setUi({ modal: null, settingsActive: false }); });
  });

  it('shows at most a few rows of a kind', async () => {
    await open();
    await search('porządki');
    expect(titles().filter((t) => t!.startsWith('Porządki'))).toHaveLength(8);
    await search('ustawienia');
    expect(titles()[0]).toBe('Ustawienia');
    expect(rows().filter((el) => el.textContent!.includes('Dostawcy') || el.textContent!.includes('Ogólne')).length).toBeLessThanOrEqual(6);
  });

  // What the user got with a few letters and Enter before.
  it.each([
    ['ust', 'Ustawienia'], ['his', 'Historia projektu'], ['nowy', 'Nowy prompt'], ['git', 'Panel: Git'], ['prz', 'Przełącz na tryb Agent'],
    ['ssh', 'SSH: nowy host'], ['not', 'Notatki: nowa notatka'], ['pok', 'Pokaż / ukryj notatki'], ['agent', 'Przełącz na tryb Agent'],
  ])('keeps the first row of "%s"', async (query, first) => {
    await open();
    await search(query);
    expect(titles()[0]).toBe(first);
  });

  it('lists the threads that wait first in Agent mode, before anything is typed', async () => {
    await open('agent');
    await settle();
    expect(titles().slice(0, 2)).toEqual(['Zbuduj raport', 'Nowy projekt…']);
    expect(rows()[0].textContent).toContain('Czeka na Ciebie');
    expect(await axeViolations(document.querySelector('[data-testid="dialog-palette"]')!)).toEqual([]);
  });

  const highlighted = () => titles()[rows().findIndex((el) => el.querySelector('[aria-selected="true"]'))];
  /** A read of the agents that ends when the test says so. */
  const slowAgents = () => {
    let end = (): void => undefined;
    providers.mockImplementationOnce(() => new Promise((done) => { end = () => done(READY); }));
    return () => act(async () => { end(); });
  };

  it('keeps the highlight on its row when others arrive, and on the best match while nothing was picked', async () => {
    await open();
    const agents = slowAgents();
    await typeInto(input(), 'nowy');
    await settle();
    for (let i = 0; i < 6; i++) await press(input(), 'ArrowDown');
    const chosen = highlighted();
    const place = titles().indexOf(chosen);
    // The threads are there before the agents.
    expect(titles()).toContain('Nowy czat');
    expect(titles()).not.toContain('Nowy czat z: Claude');
    await agents();
    await settle();
    expect(titles()).toContain('Nowy czat z: Claude');
    expect(titles().indexOf(chosen)).toBeGreaterThan(place);
    expect(highlighted()).toBe(chosen);
    // A resting pointer reports a move when the rows move under it.
    const point = (el: Element, x: number) => act(async () => { el.querySelector('[role="option"]')!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: 5 })); });
    await point(rows()[0], 5);
    await point(rows()[1], 5);
    expect(highlighted()).toBe(chosen);
    await point(rows()[1], 6);
    expect(highlighted()).toBe(titles()[1]);
    await search('ust');
    expect(highlighted()).toBe('Ustawienia');
  });

  it('has the threads that wait first at once when they are known, and keeps the highlight when they come late', async () => {
    late.read = new Promise(() => undefined);
    await open('agent');
    expect([titles()[0], highlighted()]).toEqual(['Zbuduj raport', 'Zbuduj raport']);
    await act(async () => { store.setUi({ palette: false }); });
    // The first time the palette opens nothing is known yet.
    let read = (_: unknown): void => undefined;
    late.known = { threads: [], agents: [] };
    late.read = new Promise((done) => { read = done; });
    await act(async () => { store.setUi({ palette: true }); });
    expect(highlighted()).toBe('Nowy projekt…');
    await act(async () => { read(threads.listThreads()); });
    await settle();
    expect(titles().slice(0, 2)).toEqual(['Zbuduj raport', 'Nowy projekt…']);
    expect(highlighted()).toBe('Nowy projekt…');
  });

  describe('the keyboard after a chat was picked', () => {
    let chat: Mounted; let terminal: HTMLTextAreaElement; let ui: any;
    const composer = () => document.querySelector('[data-testid="chat-composer"]');
    beforeEach(async () => {
      ui = await load('agent/agentUi');
      await open('agent');
      await act(async () => { store.setUi({ palette: false }); });
      const { AgentMain } = await load('agent/AgentMain');
      chat = await mount(h(AgentMain));
      await act(async () => { ui.openThread('login'); });
      await settle();
      await act(async () => { store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } })); });
      // jsdom hides nothing, so the field in use stays the one that opened the palette, as a terminal does for a moment.
      terminal = document.body.appendChild(document.createElement('textarea'));
      terminal.focus();
      await act(async () => { store.setUi({ palette: true }); });
    });
    afterEach(() => chat.unmount());

    it.each([
      ['a new thread', 'nowy czat', 'Nowy czat z: tester'], ['another thread', 'porządki', 'Porządki 3'], ['the thread that is shown already', 'napraw', 'Napraw logowanie'],
    ])('is in the composer: %s', async (_name, query, title) => {
      await search(query);
      await act(async () => { row(title).querySelector<HTMLElement>('[role="option"]')!.click(); });
      await vi.waitFor(async () => { await settle(); expect(document.activeElement).toBe(composer()); });
      expect(composer()).not.toBeNull();
      expect(mode()).toBe('agent');
    });
  });

  it('asks the agent of the chat on the screen for a skill or an agent, below what was begun there', async () => {
    const ui = await load('agent/agentUi');
    const { changeContent } = await load('agent/composerContent');
    const asked = async () => { await search('umiejętność'); return row('Zapisz jako umiejętność') as Element | undefined; };
    ui.useAgentUi.setState({ visibleThreadId: null, composerSeed: null });
    await open('agent');
    expect(await asked()).toBeUndefined();
    await act(async () => { store.setUi({ palette: false }); });
    ui.useAgentUi.setState({ visibleThreadId: 'login' });
    changeContent('login', { text: 'zaczęte' });
    await act(async () => { store.setUi({ palette: true }); });
    const found = await asked();
    await act(async () => { found!.querySelector<HTMLElement>('[role="option"]')!.click(); });
    await settle();
    expect(ui.useAgentUi.getState().composerSeed).toEqual({ key: 'login', text: 'zaczęte\n\nZapisz to, co zrobiliśmy, jako umiejętność.' });
    changeContent('login', { text: '' });
    ui.useAgentUi.setState({ composerSeed: null, visibleThreadId: null });
  });

  it('has nothing of a feature that is off', async () => {
    flags.on = {};
    const asked = [chatList, providers, catalog].map((f) => f.mock.calls.length);
    await open();
    for (const query of ['harmonogram', 'pulpit', 'wątki', 'użycie', 'napraw', 'nowy czat', 'umiejętności', 'tryb agent']) {
      await search(query);
      expect(titles().filter((t) => /^(Harmonogram|Pulpit|Użycie|Napraw|Nowy czat|Umiejętności|Tryb Agent)/.test(t!)), query).toEqual([]);
    }
    expect([chatList, providers, catalog].map((f) => f.mock.calls.length)).toEqual(asked);
    await search('serwery mcp');
    expect(titles()).toContain('Własne narzędzia');
  });
});
