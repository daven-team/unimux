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
vi.mock('../src/renderer/src/components/paletteMore', async (original) => { loaded.more++; return original(); });
vi.mock('../src/renderer/src/agent/agentUi', async (original) => { loaded.chat++; return original(); });

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let CommandPalette: any;
let mounted: Mounted | null = null;

const thread = (id: string, title: string, more: object = {}) => ({
  id, projectId: 'p', title, agentRef: 'unimux:tester', provider: 'claude', model: null, permission: 'ask', cwd: 'C:/p', status: 'idle',
  archived: false, createdAt: 1, updatedAt: 1, tokens: 0, unread: 0, needsYou: false, ...more,
});
const chatList = vi.fn(async () => [
  thread('login', 'Napraw logowanie', { updatedAt: 9 }), thread('ask', 'Zbuduj raport', { needsYou: true }), thread('new', ''),
  thread('gone', 'Napraw stare', { projectId: 'removed' }), thread('old', 'Napraw archiwum', { archived: true }),
  ...Array.from({ length: 12 }, (_, n) => thread(`many${n}`, `Porządki ${n}`)),
]);
const providers = vi.fn(async () => [
  { id: 'claude', displayName: 'Claude', enabled: true, agentReady: true }, { id: 'codex', displayName: 'Codex', enabled: true, agentReady: false },
]);
const entry = (name: string, more: object = {}) => ({
  agentRef: `unimux:${name}`, scope: 'unimux', projectId: null, path: 'x', hash: 'h', problems: [], editable: true, readByClaude: false,
  def: { name, description: '', instructions: '', extra: {}, unimux: { provider: 'claude' } }, ...more,
});
const catalog = vi.fn(async () => [entry('tester'), entry('zepsuty', { editable: false })]);

beforeAll(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, listSessions: async () => [], getUsage: async () => ({ providers: [] }),
    chat: { list: chatList }, providers: { list: providers }, catalog: { list: catalog },
    loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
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

beforeEach(() => { flags.on = { agentMode: true, dashboard: true, usageLedger: true, library: true }; });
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

  it('opens a page that is not pinned, one of the other mode in its mode', async () => {
    await open();
    await search('harmon');
    expect(titles()[0]).toBe('Harmonogram');
    await press(input(), 'Enter');
    expect([store.getUi().railView, mode(), store.getUi().palette]).toEqual(['schedule', 'cli', false]);
    await act(async () => { store.setUi({ palette: true }); });
    await search('galeria');
    expect(row('Galeria').textContent).toContain('W trybie Agent');
    await press(input(), 'Enter');
    expect([store.getUi().railView, mode()]).toEqual(['gallery', 'agent']);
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
    await search('nowy wątek');
    // Codex is not ready and the file of the last one cannot be read.
    expect(titles().filter((t) => t!.startsWith('Nowy wątek: '))).toEqual(['Nowy wątek: Claude', 'Nowy wątek: tester']);
    await act(async () => { row('Nowy wątek: tester').querySelector<HTMLElement>('[role="option"]')!.click(); });
    await settle();
    expect(ui.useAgentUi.getState()).toMatchObject({ visibleThreadId: null, draft: { agentRef: 'unimux:tester', projectId: 'p' } });
  });

  it('opens a row of Settings, and a section of it', async () => {
    await open();
    await search('język');
    await press(input(), 'Enter');
    expect(store.getUi()).toMatchObject({ settingsActive: true, settingsSection: { section: 'general', row: 'language' } });
    await act(async () => { store.setUi({ palette: true }); });
    await search('limit 5-godz');
    const about = rows().map((el) => el.textContent).filter((t) => t!.startsWith('Limit 5-godzinny'));
    expect(about).toEqual([expect.stringContaining('Dostawcy · Switcher kont'), expect.stringContaining('Dostawcy · Ostrzeżenia o limitach')]);
    await search('skróty klaw');
    await press(input(), 'Enter');
    expect(store.getUi().settingsSection).toMatchObject({ section: 'shortcuts' });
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

  it('has nothing of a feature that is off', async () => {
    flags.on = {};
    const asked = [chatList, providers, catalog].map((f) => f.mock.calls.length);
    await open();
    for (const query of ['harmonogram', 'pulpit', 'wątki', 'galeria', 'użycie', 'napraw', 'nowy wątek', 'umiejętności', 'tryb agent']) {
      await search(query);
      expect(titles().filter((t) => /^(Harmonogram|Pulpit|Wątki|Galeria|Użycie|Napraw|Nowy wątek|Umiejętności|Tryb Agent)/.test(t!)), query).toEqual([]);
    }
    expect([chatList, providers, catalog].map((f) => f.mock.calls.length)).toEqual(asked);
    await search('serwery mcp');
    expect(titles()).toContain('Serwery MCP');
  });
});
