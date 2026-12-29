// @vitest-environment jsdom
// The menu "..." of an open note opens under its button, also when the button is pressed with the keyboard: that click is at 0, 0.
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let h: any; let LibraryEditor: any; let ContextMenuHost: any;
beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  h = (await import('react')).createElement;
  LibraryEditor = (await load('library/LibraryEditor')).LibraryEditor;
  ContextMenuHost = (await load('ui/ContextMenu')).ContextMenuHost;
}, 120_000);

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

it('opens under the button that a key pressed', async () => {
  const item = { kind: 'note', note: { id: 'n', name: 'N', text: 'x', updatedAt: 1 } };
  mounted = await mount(h('div', null, h(LibraryEditor, { item, variant: 'panel' }), h(ContextMenuHost)));
  const button = document.querySelector<HTMLElement>('[data-testid="library-more"]')!;
  button.getBoundingClientRect = () => new DOMRect(600, 74, 28, 28);
  await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 })); });
  const menu = document.querySelector('[data-testid="library-convert"]')!.closest<HTMLElement>('[role="menu"]')!;
  await vi.waitFor(() => expect([parseFloat(menu.style.left), parseFloat(menu.style.top)]).toEqual([expect.closeTo(600, -2), expect.closeTo(102, -1.5)]));
});
