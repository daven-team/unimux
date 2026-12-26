// @vitest-environment jsdom
// The pages without a grid (components/StartPage.tsx) and the one choice of the first start (shell/firstStart.ts).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => () => undefined }), statusLog: { size: 0 } }));
const chat = vi.hoisted(() => ({ loaded: 0 }));
vi.mock('../src/renderer/src/agent/agentUi', async (original) => { chat.loaded++; return original(); });

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let store: any; let first: any; let GridView: any; let Intro: any; let drop: any;
let mounted: Mounted | null = null;
let providers: object[] = [];
const pickFolder = vi.fn(async () => 'C:/shop');

const view = (id: string, o: object = {}) => ({ id, displayName: id, status: 'connected', enabled: true, signedIn: true, agentReady: true, version: '1', installMethods: [], runningSessions: 0, updatable: true, ...o });
const project = (o: object = {}) => ({ id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', tabs: [], activeTabId: null, archive: [], ...o });

beforeAll(async () => {
  const known: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined), pickFolder,
    catalog: { list: async () => [] }, providers: { list: async () => providers }, pathsForFiles: async () => ['C:/shop', 'C:/a.txt'], pathKinds: async () => ['dir', 'file'],
    spawnCell: async () => ({ ok: true }),
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  h = (await import('react')).createElement;
  store = await load('store');
  first = await load('shell/firstStart');
  drop = await load('shell/folderDrop');
  ({ GridView } = await load('components/GridView'));
  ({ AgentModeIntro: Intro } = await load('shell/AgentModeIntro'));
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
  function Area() { return h('div', { 'data-testid': 'area', ...drop.useFolderDrop() }, h(GridView), h(Intro, { anchor: document.body })); }
  mounted = await mount(h(Area));
};
beforeEach(() => { providers = [view('claude', { status: 'notInstalled', agentReady: false }), view('codex')]; });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe('without a project', () => {
  it('there is one thing to do, and nothing about modes', async () => {
    await start([]);
    expect(get('start-screen')!.textContent).toBe('Wybierz folder, w którym mają pracować agenciOtwórz folder');
    expect([get('mode-intro'), await axeViolations(get('start-screen')!)]).toEqual([null, []]);
    await run(() => get('start-open-folder')!.click());
    expect([pickFolder.mock.calls.length, store.getS().projects.map((p: any) => p.path)]).toEqual([1, ['C:/shop']]);
  });

  it('a dropped folder becomes one', async () => {
    await start([]);
    const e: any = new Event('drop', { bubbles: true, cancelable: true });
    e.dataTransfer = { types: ['Files'], files: [{}, {}] };
    await run(() => get('area')!.dispatchEvent(e));
    expect(store.getS().projects.map((p: any) => p.path)).toEqual(['C:/shop']);
  });
});

describe('the first choice', () => {
  const addFolder = () => run(() => get('start-open-folder')!.click());

  it('comes once after the first folder; a terminal opens the page of the project and loads nothing of the chat', async () => {
    await start([]);
    await addFolder();
    expect(texts()).toEqual(['Porozmawiaj z agentem', 'Otwórz terminal']);
    expect([get('mode-intro'), await axeViolations(get('start-screen')!)]).toEqual([null, []]);
    await run(() => get('first-choice-terminal')!.click());
    expect(store.getS().settings).toMatchObject({ appMode: 'cli', agentModeIntroDismissed: true });
    await vi.waitFor(() => expect(get('start-tile-claude')).not.toBeNull());
    expect([get('first-choice-chat'), get('mode-intro'), chat.loaded]).toEqual([null, null, 0]);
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
    expect([document.querySelector('.start-screen h2')!.textContent, texts()]).toEqual(['Shop', ['Claude', 'CodexZainstaluj', 'PowerShell', 'Nowa siatka…', 'Wróć do: Praca']]);
    expect([document.querySelector('.start-screen .ui-button--primary'), await axeViolations(get('start-screen')!)]).toEqual([null, []]);
    await run(() => get('start-tile-codex')!.click());
    expect(store.getUi().install).toMatchObject({ cli: 'codex' });
    await run(() => get('start-back-to')!.click());
    expect(store.getS().projects[0].tabs.map((t: any) => t.name)).toEqual(['Praca']);
  });
});
