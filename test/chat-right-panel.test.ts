// @vitest-environment jsdom
// The panel beside a chat (agent/RightPanel.tsx): "Hide the library" of its Library tab closes this panel, not the column.
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true, useFeature: () => true, featureFlags: () => ({}), useFeatureFlags: () => ({}), loadFeatures: async () => undefined }));
vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }) }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const load = (file: string) => import(/* @vite-ignore */ `${src}${file}`);
let h: any; let store: any; let ui: any; let RightPanel: any; let ContextMenuHost: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, loadSnapshot: () => new Promise(() => undefined), applyStateEdit: () => new Promise(() => undefined),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  h = (await import('react')).createElement;
  store = await load('store');
  ui = await load('agent/agentUi');
  ({ RightPanel } = await load('agent/RightPanel'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
}, 60000);

afterEach(async () => { await mounted?.unmount(); mounted = null; });

it('hides the Library of the side panel and leaves its column closed', async () => {
  store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, notesOpen: false, settings: { ...st.s.settings, language: 'pl' } } }));
  ui.useAgentUi.setState({ rightPanel: 'library' });
  mounted = await mount(h('div', null, h(RightPanel, { thread: null, draft: null }), h(ContextMenuHost)));
  const empty = document.querySelector('[data-testid="library-empty"]')!;
  await act(async () => { empty.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
  const hide = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent!.startsWith('Ukryj bibliotekę'))!;
  // The key of the Library opens the column from here, so the item does not show it.
  expect(hide.textContent).toBe('Ukryj bibliotekę');
  await act(async () => { hide.click(); });
  expect(store.getS().libraryOpen).toBe(false);
  expect(ui.useAgentUi.getState().rightPanel).toBeNull();
  expect(document.querySelector('[data-testid="chat-right-panel"]')).toBeNull();
});

it('leads to the prompts of the gallery from an empty library, its menu and the list of prompts', async () => {
  store.useStore.setState((st: any) => ({ s: { ...st.s, notes: [], snippets: [], settings: { ...st.s.settings, language: 'pl' } } }));
  ui.useAgentUi.setState({ rightPanel: 'library' });
  mounted = await mount(h('div', null, h(RightPanel, { thread: null, draft: null }), h(ContextMenuHost)));
  const follow = async (testId: string) => {
    store.setUi({ railView: null });
    await act(async () => { document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click(); });
    return store.getUi().railView;
  };
  expect(await follow('library-empty-gallery')).toBe('gallery');
  await follow('library-new');
  expect(await follow('library-new-gallery')).toBe('gallery');
  await act(async () => { store.update((s: any) => ({ ...s, snippets: [{ id: 's', name: 'Plan', text: 'x', autoSend: false }] })); });
  expect(document.querySelector('[data-testid="library-gallery"]')).toBeNull();
  await follow('library-filter-prompts');
  expect(await follow('library-gallery')).toBe('gallery');
});
