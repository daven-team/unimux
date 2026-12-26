// @vitest-environment jsdom
// The button that copies says so itself for a moment, and never when nothing was copied.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
const clipboardWrite = vi.fn();
let h: any; let CopyButton: any; let mounted: Mounted;
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', clipboardWrite });
  h = (await import('react')).createElement;
  (await load('store')).useStore.setState({ s: { settings: { language: 'pl' } } });
  ({ CopyButton } = await load('components/CopyButton'));
}, 60_000);
beforeEach(() => { vi.useFakeTimers(); clipboardWrite.mockClear(); });
afterEach(async () => { await mounted.unmount(); vi.useRealTimers(); });

const button = (): HTMLButtonElement => mounted.container.querySelector('button')!;
const said = () => mounted.container.querySelector('[role="status"]')!.textContent;
const press = () => act(async () => { button().click(); await vi.advanceTimersByTimeAsync(0); });

it('says that it copied, then what it does again', async () => {
  mounted = await mount(h(CopyButton, { text: 'abc' }));
  expect(button().textContent).toBe('Kopiuj');
  await press();
  expect(clipboardWrite).toHaveBeenCalledWith('abc');
  expect(button().textContent).toBe('Skopiowano');
  // A screen reader hears it, and the place of the longer word was kept from the start.
  expect(said()).toBe('Skopiowano');
  expect(button().querySelector('[data-other]')!.getAttribute('data-other')).toBe('Kopiuj');
  expect(button().querySelector('svg')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect([button().textContent, said()]).toEqual(['Kopiuj', '']);
  expect(button().querySelector('[data-other]')!.getAttribute('data-other')).toBe('Skopiowano');
});

it('says nothing when the copy was refused', async () => {
  mounted = await mount(h(CopyButton, { text: async () => false }));
  await press();
  expect([button().textContent, said()]).toEqual(['Kopiuj', '']);
});

it('says it for the button of a public key too', async () => {
  const { PublicKey } = await load('components/ssh/PublicKey');
  mounted = await mount(h(PublicKey, { text: 'ssh-ed25519 AAAA' }));
  await press();
  expect(said()).toBe('Skopiowano');
});
