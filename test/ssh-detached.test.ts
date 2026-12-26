// @vitest-environment jsdom
// The details of hosts and keys in a window with one grid of its own: nothing there that only the main window has.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));
vi.mock('../src/renderer/src/windowRole', async (original) => ({ ...await original<any>(), detachedId: 'd1' }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let store: any; let details: any; let Screen: any; let h: any;
let mounted: Mounted;
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  Element.prototype.scrollIntoView = () => undefined; // jsdom has none
  store = await load('store');
  details = await load('sshDetails');
  for (const file of ['HostForms', 'IdentityForms']) await load(`components/ssh/${file}`);
  const { RightPanel } = await load('shell/RightPanel');
  h = (await import('react')).createElement;
  Screen = () => h(RightPanel);
}, 120000);

beforeEach(async () => {
  store.useStore.setState((st: any) => ({ ready: true, s: { ...st.s, settings: { ...st.s.settings, language: 'pl' }, projects: [], sshHosts: [{ id: 'w1', label: 'web-1', address: '10.0.0.4', port: 22, username: 'alice', createdAt: 1, updatedAt: 1 }], sshIdentities: [] } }));
  (await load('sshStore')).useSshStore.setState({ vault: { storage: 'dpapi', keys: [], savedPasswords: [], lockedPasswords: [], savedIdentityPasswords: [], lockedIdentityPasswords: [], readOnly: false } });
  (await load('shell/rightPanelStore')).useRightPanel.setState({ available: 1400, last: 'right', tab: null, details: {}, hidden: null });
  mounted = await mount(h(Screen));
});
afterEach(() => mounted.unmount());

const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: HTMLElement | null) => act(async () => { el!.click(); });

it('a host has no "Pliki" and no way to make a new key there', async () => {
  await act(async () => { void details.openSshDetail({ kind: 'sshHost', id: 'w1' }); });
  await vi.waitFor(() => act(async () => expect($('ssh-editor-connect')).not.toBeNull()));
  expect($('ssh-editor-files')).toBeNull();
  await click($('ssh-form-more'));
  await click($('ssh-field-key'));
  expect($('select-option-')).not.toBeNull();
  expect($('select-option-:new')).toBeNull();
});
