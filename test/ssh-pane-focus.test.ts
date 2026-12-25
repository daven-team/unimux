// @vitest-environment jsdom
// Closing the details of the SSH view (a detail of the right panel) gives the focus to its card in the next frame, but not when another pane opened by then.
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { mount, press } from './helpers/dom';

vi.mock('../src/renderer/src/components/ssh/HostEditor', async () => {
  const { createElement } = await import('react');
  return { HostEditor: () => createElement('input', { 'data-testid': 'label' }) };
});
for (const name of ['IdentityEditor', 'KeyEditor', 'NewKeyEditor', 'KnownHostsView']) vi.doMock(`../src/renderer/src/components/ssh/${name}`, () => ({ [name]: () => null }));
vi.mock('../src/renderer/src/components/sftp/SftpView', () => ({ SftpView: () => null }));
vi.mock('../src/renderer/src/sftp', () => ({ openSftp: vi.fn() }));
vi.mock('../src/renderer/src/ssh', () => ({
  confirmRemoveSshHost: vi.fn(), openHostInCell: vi.fn(), openHostsAsGrid: vi.fn(),
  showSshDetail: (detail: unknown) => ssh.useSshStore.setState({ detail }),
}));

const base = '../src/renderer/src/';
let ssh: any; let store: any; let view: any; let h: any; let right: any; let RightPanel: any;
const frames: (() => void)[] = [];
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  ssh = await import(/* @vite-ignore */ `${base}sshStore`);
  store = await import(/* @vite-ignore */ `${base}store`);
  view = await import(/* @vite-ignore */ `${base}components/ssh/SshView`);
  right = await import(/* @vite-ignore */ `${base}shell/rightPanelStore`);
  ({ RightPanel } = await import(/* @vite-ignore */ `${base}shell/RightPanel`));
  ({ createElement: h } = await import('react'));
});
afterEach(() => { frames.length = 0; });

const host = (id: string) => ({ id, label: id, host: '127.0.0.1', port: 22, username: 'alice', auth: 'password', tags: [] });
const show = (hostId: string | null) => act(async () => ssh.useSshStore.setState({ viewOpen: true, viewActive: true, section: 'hosts', detail: hostId && { kind: 'host', hostId } }));
const close = () => act(async () => { document.querySelector<HTMLElement>('[data-testid="right-panel-close"]')!.click(); });
const nextFrame = () => act(async () => { for (const f of frames.splice(0)) f(); });

async function open() {
  await act(async () => store.useStore.setState((st: any) => ({ s: { ...st.s, libraryOpen: false, sshHosts: [host('web-1'), host('web-2')] } })));
  await act(async () => right.useRightPanel.setState({ available: 1400, last: 'right', tab: null }));
  const m = await mount(h('div', null, h('div', { 'data-under-panel': '' }, h(view.SshView)), h(RightPanel)));
  await show('web-1');
  return m;
}

it('gives the focus to the card of the closed pane', async () => {
  const m = await open();
  await close();
  await nextFrame();
  expect(document.activeElement?.closest('[data-host-id]')?.getAttribute('data-host-id')).toBe('web-1');
  await m.unmount();
});

it('leaves the focus in a pane that opened before the next frame', async () => {
  const m = await open();
  await close();
  await show('web-2');
  const field = document.querySelector<HTMLElement>('[data-testid="label"]')!;
  field.focus();
  await nextFrame();
  expect(document.activeElement).toBe(field);
  await m.unmount();
});

it('lies over the list in a narrow window with the focus, so Esc still closes it', async () => {
  const m = await open();
  await show(null);
  const card = document.querySelector<HTMLElement>('[data-host-id="web-1"]')!;
  card.focus();
  await show('web-1');
  expect(document.activeElement).toBe(card);
  // The window gets too narrow for both.
  await act(async () => right.useRightPanel.setState({ available: 700 }));
  const closeButton = document.querySelector<HTMLElement>('[data-testid="right-panel-close"]')!;
  expect([right.frameNow().over, document.activeElement]).toEqual([true, closeButton]);
  await press(closeButton, 'Escape');
  await nextFrame();
  expect(document.querySelector('[data-testid="ssh-detail"]')).toBeNull();
  expect(document.activeElement?.getAttribute('data-host-id')).toBe('web-1');
  await m.unmount();
});

it('closes with Esc from a field, and is named after the host', async () => {
  const m = await open();
  expect(document.querySelector('[data-testid="right-panel"]')!.getAttribute('aria-label')).toBe('web-1');
  const field = document.querySelector<HTMLElement>('[data-testid="label"]')!;
  field.focus();
  await press(field, 'Escape');
  expect(document.querySelector('[data-testid="ssh-detail"]')).toBeNull();
  expect(ssh.useSshStore.getState().detail).toBeNull();
  await m.unmount();
});
