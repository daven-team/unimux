// @vitest-environment jsdom
// The grid beside a file: both sides need room, so the panels make place for it, and it has a cross on its edge.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SPLIT_EDGE, SPLIT_MIN_SIDE } from '../src/shared/splitView';
import { mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

const load = (file: string) => import(/* @vite-ignore */ `../src/renderer/src/${file}`);
let h: any; let store: any; let files: any; let split: any; let right: any; let SplitDivider: any;
let mounted: Mounted | null = null;
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined }, { get: (t, key) => (key in t ? (t as any)[key] : () => new Promise(() => undefined)) }));
  h = (await import('react')).createElement;
  store = await load('store');
  files = await load('files');
  split = await load('splitView');
  right = await load('shell/rightPanelStore');
  ({ SplitDivider } = await load('components/SplitDivider'));
  split.initSplitView({ surface: () => right.frameNow().surface, makeRoom: right.makeSplitRoom });
}, 60_000);

const surface = () => right.frameNow().surface;
const start = (available: number) => act(async () => {
  split.useSplitStore.setState({ on: false });
  store.useStore.setState((st: any) => ({ s: {
    ...st.s, activeProjectId: 'p', projects: [{ id: 'p', name: 'P', path: 'C:/p', color: '#3b82f6', tabs: [], archive: [] }],
    sidebarCollapsed: false, sidebarWidth: 280, libraryOpen: true, snippetsWidth: 300, settings: { ...st.s.settings, appMode: 'cli', language: 'pl' },
  } }));
  store.setUi({ railView: null, pageRight: null, settingsActive: false });
  right.useRightPanel.setState({ available, isChatOpen: false, hidden: null });
  files.useFileStore.setState({ documents: [{ id: 'd', projectId: 'p', relativePath: 'a.ts', name: 'a.ts', text: '', savedText: '', status: 'ready' }], activeFileId: 'd' });
});
beforeEach(() => { localStorage.clear(); });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

it('puts the panels away when both sides would not fit beside them, and comes back when a panel closes', async () => {
  await start(1000);
  expect([surface(), right.frameNow().left > 0]).toEqual(['file', true]);
  await act(async () => split.openBesideGrid('d'));
  expect(surface()).toBe('split');
  const { left, right: width } = right.frameNow();
  expect(1000 - 48 - left - width).toBeGreaterThanOrEqual(2 * SPLIT_MIN_SIDE + SPLIT_EDGE);
  // A panel opened later is what the user asked for: the file shows alone beside it.
  await act(async () => { store.update((s: any) => ({ ...s, sidebarCollapsed: false, sidebarWidth: 330 })); });
  expect([surface(), split.gridCovered(false, false)]).toEqual(['file', true]);
  await act(async () => { store.update((s: any) => ({ ...s, sidebarCollapsed: true })); });
  expect([surface(), split.gridCovered(false, false)]).toEqual(['split', false]);
});

it('leaves the panels alone in a wide window', async () => {
  await start(1800);
  await act(async () => split.openBesideGrid('d'));
  expect([surface(), store.getS().sidebarCollapsed, store.getS().libraryOpen]).toEqual(['split', false, true]);
});

it('ends with the cross on its edge', async () => {
  await start(1800);
  await act(async () => split.openBesideGrid('d'));
  mounted = await mount(h(SplitDivider));
  const cross = document.querySelector<HTMLElement>('[data-testid="split-close"]')!;
  expect(cross.getAttribute('aria-label')).toBe('Zamknij widok obok');
  await act(async () => cross.click());
  expect([split.useSplitStore.getState().on, surface()]).toEqual([false, 'file']);
});
