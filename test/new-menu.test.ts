// @vitest-environment jsdom
// The one menu of everything new (components/newMenu.tsx).
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));
const menu = vi.hoisted(() => ({ items: [] as readonly any[] }));
vi.mock('../src/renderer/src/ui/ContextMenu', async (original) => ({ ...await original<object>(), openMenuAt: (_el: HTMLElement, items: readonly any[]) => { menu.items = items; } }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let store: any; let newMenuItems: any; let openNewMenu: any;
let isGitRepo: () => Promise<boolean>;

const cell = (i: number) => ({ id: `c${i}`, profileId: 'claude' });
const project = (cells: number) => ({
  id: 'p', name: 'Shop', path: 'C:/shop', color: '#888', archive: [], activeTabId: 'g',
  tabs: [{ id: 'g', name: 'Grid', layout: { cols: 1, rows: 1, areas: [] }, cells: Array.from({ length: cells }, (_, i) => cell(i)) }],
});
const agents = (count: number) => Array.from({ length: count }, (_, i) => ({ agentRef: `unimux:a${i}`, name: `Agent ${i}` }));
const labelOf = (item: any) => item.header ?? item.label ?? '-';

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', catalog: { list: async () => [] }, isGitRepo: () => isGitRepo(), on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) } as Record<string, unknown>, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  store = await load('store');
  ({ newMenuItems, openNewMenu } = await load('components/newMenu'));
}, 60000);
beforeEach(() => {
  store.setUi({ install: null, cliStatus: { gemini: { cli: 'gemini', state: 'missing', checkedAt: 1 } } });
  store.useStore.setState((st: any) => ({ s: {
    ...st.s, projects: [project(1)], activeProjectId: 'p', presets: [],
    sshHosts: Array.from({ length: 30 }, (_, i) => ({ id: `h${i}`, label: `Host ${i}`, host: 'x', port: 22, user: 'u' })),
    profiles: [['claude', 'Claude'], ['codex', 'Codex'], ['gemini', 'Gemini'], ['shell', 'Terminal']].map(([id, name]) => ({ id, name, cli: id, args: '', color: '#888' })),
    settings: { ...st.s.settings, language: 'pl', lastProfileId: 'codex', shell: 'pwsh' },
  } }));
});

it('stays short with thirty servers and many agents: the one used last first, the rest one step deeper', () => {
  const items = newMenuItems({ project: project(1), agents: agents(7), isRepo: true });
  expect(items.slice(0, 9).map(labelOf).map((l: string) => l.split(' (')[0])).toEqual(['Codex', 'Claude', 'Gemini', 'Agent 0', 'Agent 1', 'Agent 2', 'Agent 3', 'Więcej agentów', 'Terminal']);
  expect(items.slice(9).map(labelOf)).toEqual(expect.arrayContaining(['Serwer SSH', 'W osobnej kopii projektu', 'Nowa siatka…']));
  expect(items[8].shortcut).toBe('PowerShell');
  expect(items.length).toBeLessThanOrEqual(15);
  const sub = (id: string) => items.find((i: any) => i.testId === id).submenu;
  expect(sub('new-menu-more-agents').length).toBe(3);
  expect(labelOf(sub('new-menu-ssh').at(-1))).toBe('Wszystkie hosty…');
  // A copy of the project only for what can work in it.
  expect(sub('new-menu-worktree').map(labelOf)).toEqual(['Codex', 'Claude']);
});

it('has an icon in front of every row', () => {
  const rows = newMenuItems({ project: project(1), agents: agents(7), isRepo: true }).filter((i: any) => i.onSelect);
  expect(rows.filter((i: any) => !i.icon && !i.media).map(labelOf)).toEqual([]);
});

it('has no copy of the project outside Git, and offers to install what is missing', () => {
  const items = newMenuItems({ project: project(1), agents: [], isRepo: false });
  expect(items.some((i: any) => i.testId === 'new-menu-worktree' || i.testId === 'new-menu-more-agents')).toBe(false);
  const gemini = items.find((i: any) => i.label === 'Gemini');
  expect(gemini.shortcut).toBe('Zainstaluj');
  gemini.onSelect();
  expect(store.getUi().install).toMatchObject({ cli: 'gemini' });
});

it('says that a grid is full, and only a new grid is left', () => {
  const items = newMenuItems({ project: project(20), agents: agents(5), isRepo: true });
  expect(items[0]).toEqual({ header: 'Siatka jest pełna (20)' });
  const free = items.filter((i: any) => i.onSelect && !i.disabled).map(labelOf);
  expect(free).toEqual(['Gemini', 'Nowa siatka…']);
  expect(items.find((i: any) => i.testId === 'new-menu-ssh').disabled).toBe(true);
});

it('names the shells when there are several', () => {
  store.useStore.setState((st: any) => ({ s: { ...st.s, profiles: [...st.s.profiles, { id: 'wsl', name: 'WSL', cli: 'shell', args: '', color: '#888' }] } }));
  expect(newMenuItems({ project: project(1), agents: [], isRepo: false }).map(labelOf)).toEqual(expect.arrayContaining(['PowerShell', 'WSL']));
});

it('keeps the copy of the project while Git answers slowly, and remembers what it said', async () => {
  vi.useFakeTimers();
  try {
    const open = async () => {
      const opened = openNewMenu(document.body);
      await vi.advanceTimersByTimeAsync(400);
      await opened;
      return menu.items.some((i: any) => i.testId === 'new-menu-worktree');
    };
    const slow = (answer: boolean) => { isGitRepo = () => new Promise((resolve) => { setTimeout(() => resolve(answer), 450); }); };
    slow(false);
    expect(await open()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(await open()).toBe(false);
    slow(true);
    await vi.advanceTimersByTimeAsync(100);
    await open();
    await vi.advanceTimersByTimeAsync(100);
    expect(await open()).toBe(true);
  } finally { vi.useRealTimers(); }
});
