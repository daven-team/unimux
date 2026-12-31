// @vitest-environment jsdom
/** The row of the one shortcut that another program can have. */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('says when another program has the key of the quick question, and only then', async () => {
  let tell: (isTaken: boolean) => void = () => undefined;
  const on = (event: string, listener: (isTaken: boolean) => void) => { if (event === 'desk:quickKey') tell = listener; return () => undefined; };
  Object.assign(window, { mc: { platform: 'win32', on, features: async () => ({ desk: true }), desk: { isQuickKeyTaken: async () => true } } });
  const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
  const { takeFeatures } = await load('features');
  takeFeatures({ desk: true });
  const { ShortcutsSettings } = await load('components/ShortcutsSettings');
  const box = document.body.appendChild(document.createElement('div'));
  await act(async () => createRoot(box).render(createElement(ShortcutsSettings)));
  const row = () => box.querySelector('[data-shortcut="quick.ask"]')!.textContent;
  await vi.waitFor(() => expect(row()).toContain('Another program already uses this shortcut.'));
  await act(async () => tell(false));
  expect(row()).not.toContain('Another program');
  expect(box.textContent!.match(/Change/g)!.length, 'the other rows are there too').toBeGreaterThan(50);
});
