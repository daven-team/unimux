// @vitest-environment jsdom
// The page over the frozen screen (src/renderer/src/screen/ScreenPage.tsx) as a component; its rules are in screen-picture.test.ts.
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

const cancel = vi.fn(async () => undefined);
let h: any; let ScreenPage: any;
let mounted: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', screen: { cancel } } as Record<string, unknown>, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('ImageData', class {});
  // jsdom has no canvas.
  const pen = new Proxy({}, { get: (_t, key) => (key === 'measureText' ? () => ({ width: 10 }) : () => undefined), set: () => true });
  HTMLCanvasElement.prototype.getContext = (() => pen) as never;
  h = (await import('react')).createElement;
  // A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
  ({ ScreenPage } = await import(/* @vite-ignore */ `${'../src/renderer/src/'}screen/ScreenPage`));
}, 60000);

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

it('hears its keys when it says that it has drawn: the window comes up then', async () => {
  const image = { width: 4, height: 2, rgba: new Uint8Array(32), windows: [] };
  let heard = -1;
  const onDrawn = (): void => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    heard = cancel.mock.calls.length;
  };
  await act(async () => { mounted = await mount(h(ScreenPage, { image, onDrawn })); });
  expect(heard).toBe(1);
});
