// @vitest-environment jsdom
// Closing the details of a host gives the focus back to the panel they were opened from; in a narrow window they lie over
// the work and Esc closes them.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mount, press, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let store: any; let ssh: any; let details: any; let right: any; let h: any; let Screen: any;
let mounted: Mounted;
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  store = await load('store');
  ssh = (await load('sshStore')).useSshStore;
  details = await load('sshDetails');
  right = await load('shell/rightPanelStore');
  await load('components/ssh/HostForms');
  const { SshPanel } = await load('components/ssh/SshPanel');
  const { RightPanel } = await load('shell/RightPanel');
  h = (await import('react')).createElement;
  Screen = () => h('div', null, h('div', { 'data-under-panel': '' }, h(SshPanel)), h(RightPanel));
}, 120000);

const host = (id: string) => ({ id, label: id, address: '127.0.0.1', port: 22, username: 'alice', createdAt: 1, updatedAt: 1 });
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const closeButton = () => $('[data-testid="right-panel-close"]')!;
const inPanel = () => document.activeElement?.closest('[data-testid="ssh-panel"]') !== null && document.activeElement !== document.body;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)); });
const openByPencil = async (id: string) => {
  const pencil = $(`[data-testid="ssh-tile-${id}"] [data-testid="ssh-host-edit"]`)!;
  await act(async () => { pencil.focus(); pencil.click(); });
  await vi.waitFor(() => act(async () => expect($('[data-testid="ssh-editor"]')).not.toBeNull()));
};
beforeEach(async () => {
  store.useStore.setState((st: any) => ({ ready: true, s: { ...st.s, settings: { ...st.s.settings, language: 'pl' }, libraryOpen: false, sshHosts: [host('web-1'), host('web-2')], sshIdentities: [] } }));
  ssh.setState({ section: 'hosts' });
  details.useSshDetail.setState({ open: null });
  right.useRightPanel.setState({ available: 1400, last: 'right', tab: null, details: {} });
  mounted = await mount(h(Screen));
});
afterEach(() => mounted.unmount());

it('gives the focus back to the panel, and is named after the host', async () => {
  await openByPencil('web-1');
  expect($('[data-testid="right-panel"]')!.getAttribute('aria-label')).toBe('web-1');
  await act(async () => { closeButton().focus(); closeButton().click(); });
  await settle();
  expect([$('[data-testid="ssh-editor"]'), inPanel()]).toEqual([null, true]);
});

it('Esc in a field closes it too', async () => {
  await openByPencil('web-1');
  const field = $('[data-field="label"]')!;
  await act(async () => field.focus());
  await press(field, 'Escape');
  await settle();
  expect([$('[data-testid="ssh-editor"]'), inPanel()]).toEqual([null, true]);
});

it('leaves the focus in another detail that opened meanwhile', async () => {
  await openByPencil('web-1');
  await act(async () => { closeButton().focus(); closeButton().click(); });
  await openByPencil('web-2');
  const field = $('[data-field="label"]')!;
  await act(async () => field.focus());
  await settle();
  expect(document.activeElement).toBe(field);
});

it('lies over the work in a narrow window with the focus, so Esc still closes it', async () => {
  await openByPencil('web-1');
  await act(async () => right.useRightPanel.setState({ available: 700 }));
  expect(right.frameNow().over).toBe(true);
  expect(document.activeElement).toBe(closeButton());
  await press(closeButton(), 'Escape');
  await settle();
  expect([$('[data-testid="ssh-editor"]'), inPanel()]).toEqual([null, true]);
});
