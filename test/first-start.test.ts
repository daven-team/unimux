// @vitest-environment jsdom
// The pages without a grid (components/StartPage.tsx) and the one choice of the first start (shell/firstStart.ts).
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => () => undefined }), statusLog: { size: 0 } }));
const chat = vi.hoisted(() => ({ loaded: 0 }));
vi.mock('../src/renderer/src/agent/agentUi', async (original) => { chat.loaded++; return original(); });

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let store: any; let first: any; let GridView: any; let files: any; let toasts: any;
let mounted: Mounted | null = null;
let providers: object[] = [];
let agents: object[] = [];
const pickFolder = vi.fn(async () => 'C:/shop');

const view = (id: string, o: object = {}) => ({ id, displayName: id, status: 'connected', enabled: true, signedIn: true, agentReady: true, version: '1', installMethods: [], runningSessions: 0, updatable: true, ...o });
const project = (o: object = {}) => ({ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [], ...o });

beforeAll(async () => {
  const known: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined), pickFolder,
    catalog: { list: async () => agents }, providers: { list: async () => providers }, pathsForFiles: async () => ['C:/shop', 'C:/a.txt'], pathKinds: async () => ['dir', 'file'],
    spawnCell: async () => ({ ok: true }),
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  h = (await import('react')).createElement;
  store = await load('store');
  first = await load('shell/firstStart');
  files = await load('files');
  toasts = await load('ui/Toast');
  ({ GridView } = await load('components/GridView'));
}, 120000);

const run = (change: () => unknown) => act(async () => { await change(); });
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const texts = () => [...document.querySelectorAll('[data-testid="start-screen"] button')].map((b) => b.textContent);
/** The app starts with this data. */
const start = async (projects: object[], settings: object = {}) => {
  store.setUi({ install: null, modal: null, cliStatus: { claude: { cli: 'claude', state: 'ok', checkedAt: 1 }, codex: { cli: 'codex', state: 'missing', checkedAt: 1 } } });
  store.useStore.setState((st: any) => ({ ready: true, s: {
    ...st.s, projects, activeProjectId: (projects[0] as any)?.id ?? null, detachedWindows: [], workspaceOrder: [],
    profiles: [['claude', 'Claude'], ['codex', 'Codex'], ['shell', 'Terminal']].map(([id, name]) => ({ id, name, cli: id, args: '', color: '#888' })),
    settings: { ...st.s.settings, language: 'pl', appMode: 'cli', shell: 'pwsh', agentModeIntroDismissed: undefined, agentMode: undefined, ...settings },
  } }));
  first.noteStart();
  mounted = await mount(h(GridView));
};
beforeEach(() => { agents = []; providers = [view('claude', { status: 'notInstalled', agentReady: false }), view('codex')]; });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const dropOn = (id: string) => run(() => {
  const e: any = new Event('drop', { bubbles: true, cancelable: true });
  e.dataTransfer = { types: ['Files'], files: [{}, {}] };
  get(id)!.dispatchEvent(e);
});

describe('the language', () => {
  const systemIs = (...languages: string[]) => vi.stubGlobal('navigator', new Proxy(window.navigator, { get: (t, key) => (key === 'languages' ? languages : Reflect.get(t, key, t)) }));
  const chosen = async (language: string | null, ...system: string[]) => {
    const i18n = await load('i18n');
    systemIs(...system);
    store.useStore.setState((st: any) => ({ s: { ...st.s, settings: { ...st.s.settings, language } } }));
    i18n.adoptSystemLanguage();
    return store.getS().settings.language;
  };
  afterEach(() => vi.stubGlobal('navigator', window.navigator));

  it('is the one of the system, and asked for only when the app does not have that one', async () => {
    expect([await chosen(null, 'de-AT', 'en'), await chosen(null, 'pt_BR'), await chosen('fr', 'de-DE')]).toEqual(['de', 'pt', 'fr']);
    // English is only the second one here: the screen asks, in the nearest language there is.
    expect([await chosen(null, 'ja-JP', 'en-US'), await chosen(null)]).toEqual([null, null]);
  });
});

describe('without a project', () => {
  it('there is one thing to do, and nothing about modes', async () => {
    await start([]);
    expect(get('start-screen')!.textContent).toBe('Wybierz folder, w którym mają pracować agenciOtwórz folder');
    expect(await axeViolations(get('start-screen')!)).toEqual([]);
    await run(() => get('start-open-folder')!.click());
    expect([pickFolder.mock.calls.length, store.getS().projects.map((p: any) => p.path)]).toEqual([1, ['C:/shop']]);
  });

  const opened = () => files.useFileStore.getState().documents.map((d: any) => d.source?.path);
  afterEach(() => run(() => files.useFileStore.setState({ documents: [], activeFileId: null })));

  it('a dropped folder becomes one, and a file opens', async () => {
    await start([]);
    await dropOn('start-screen');
    expect([store.getS().projects.map((p: any) => p.path), opened(), toasts.toastRows()]).toEqual([['C:/shop'], ['C:/a.txt'], []]);
  });

  // SFTP, the forms and the settings work without a project and take files themselves.
  it('no other view of the work area takes a folder for a project', () => {
    expect(readFileSync('src/renderer/src/App.tsx', 'utf8')).not.toMatch(/folderDrop|onDrop/);
  });
});

describe('the first choice', () => {
  const addFolder = () => run(() => get('start-open-folder')!.click());

  it('comes once after the first folder; a terminal opens the page of the project and loads nothing of the chat', async () => {
    await start([]);
    await addFolder();
    expect(texts()).toEqual(['Porozmawiaj z agentem', 'Pracuj w terminalu']);
    expect(await axeViolations(get('start-screen')!)).toEqual([]);
    await run(() => get('first-choice-terminal')!.click());
    expect(store.getS().settings).toMatchObject({ appMode: 'cli', agentModeIntroDismissed: true });
    await vi.waitFor(() => expect(get('start-tile-claude')).not.toBeNull());
    expect([get('first-choice-chat'), chat.loaded]).toEqual([null, 0]);
    // Neither the second start nor another first folder asks again.
    const { projects, settings } = store.getS();
    await mounted!.unmount();
    await start(projects, settings);
    expect(get('first-choice-chat')).toBeNull();
    await mounted!.unmount();
    await start([], settings);
    await addFolder();
    expect(get('first-choice-chat')).toBeNull();
  });

  it('a chat opens Agent mode with the first agent that can work', async () => {
    await start([]);
    await addFolder();
    const id = store.getS().activeProjectId;
    await run(() => get('first-choice-chat')!.click());
    expect(store.getS().settings).toMatchObject({ appMode: 'agent', agentModeIntroDismissed: true });
    const ui = await load('agent/agentUi');
    await vi.waitFor(() => expect(ui.useAgentUi.getState().draft).toMatchObject({ agentRef: 'builtin:codex', projectId: id }));
    // With none the middle of Agent mode asks: no chat with one that cannot answer.
    providers = [view('claude', { signedIn: false })];
    ui.useAgentUi.setState({ draft: null });
    await (await load('agent/firstChat')).openFirstChat(id);
    expect(ui.useAgentUi.getState().draft).toBeNull();
  });

  it('never comes to data that has a project already, nor to one who began on their own', async () => {
    await start([project()]);
    await vi.waitFor(() => expect(get('start-tile-claude')).not.toBeNull());
    expect(get('first-choice-chat')).toBeNull();
    await mounted!.unmount();
    await start([]);
    const cells = [{ id: 'c', profileId: 'shell' }];
    const tab = { id: 'g', name: 'Grid', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells };
    await run(() => { first.skipFirstChoice(); });
    await addFolder();
    expect(get('first-choice-chat')).not.toBeNull();
    await mounted!.unmount();
    store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [project({ tabs: [tab], activeTabId: 'g' })], activeProjectId: 'p' } }));
    first.skipFirstChoice();
    store.useStore.setState((st: any) => ({ s: { ...st.s, projects: [project()] } }));
    mounted = await mount(h(GridView));
    await vi.waitFor(() => expect(get('start-tile-claude')).not.toBeNull());
    expect(get('first-choice-chat')).toBeNull();
  });
});

describe('a project without a grid', () => {
  it('starts an agent with one click, installs a missing one and has the way back to the last grid', async () => {
    const last = { id: 'old', name: 'Praca', layout: { cols: 1, rows: 1, areas: [{ col: 0, row: 0, colSpan: 1, rowSpan: 1 }] }, cells: [{ id: 'x', profileId: 'shell' }], closedAt: 2 };
    await start([project({ archive: [last, { ...last, id: 'older', name: 'Stara', closedAt: 1 }] })], { agentModeIntroDismissed: true });
    await vi.waitFor(() => expect(get('start-tile-claude')).not.toBeNull());
    expect([document.querySelector('.start-screen h2')!.textContent, texts()]).toEqual(['Shop', ['Claude', 'CodexZainstaluj', 'Terminal', 'Nowa siatka…', 'Wróć do: Praca']]);
    expect(get('start-tile-shell')!.title).toBe('Terminal\nPowerShell');
    expect([document.querySelector('.start-screen .ui-button--primary'), await axeViolations(get('start-screen')!)]).toEqual([null, []]);
    await run(() => get('start-tile-codex')!.click());
    expect(store.getUi().install).toMatchObject({ cli: 'codex' });
    await run(() => get('start-back-to')!.click());
    expect(store.getS().projects[0].tabs.map((t: any) => t.name)).toEqual(['Praca']);
  });

  it('tells two agents of one name apart', async () => {
    const agent = (scope: string) => ({ agentRef: `${scope}:rev`, scope, editable: true, problems: [], def: { name: 'rev', unimux: { provider: 'claude' } } });
    agents = [agent('user'), agent('project')];
    await start([project()], { agentModeIntroDismissed: true });
    await vi.waitFor(() => expect(get('start-tile-agent')).not.toBeNull());
    const tiles = [...document.querySelectorAll<HTMLElement>('[data-testid="start-tile-agent"]')];
    const places = tiles.map((el) => el.querySelector('.start-tile__place')!.textContent);
    expect(new Set(places)).toEqual(new Set(['Dla mnie', 'Projekt']));
    expect(tiles.map((el) => el.title)).toEqual(places.map((place) => `rev\n${place}`));
  });
});

// Last: it loads the code of the chat.
describe('Agent mode without a project', () => {
  it('takes a dropped folder too', async () => {
    await start([], { appMode: 'agent' });
    await mounted!.unmount();
    mounted = await mount(h((await load('agent/AgentMain')).AgentMain));
    await vi.waitFor(() => expect(get('agent-no-project')).not.toBeNull());
    await dropOn('agent-no-project');
    expect(store.getS().projects.map((p: any) => p.path)).toEqual(['C:/shop']);
  });
});
