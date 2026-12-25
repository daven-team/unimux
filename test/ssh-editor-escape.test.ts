// @vitest-environment jsdom
// Esc in a field of the host editor in the right panel: the list of the field closes first, the editor with the next press.
import { act } from 'react';
import { beforeAll, expect, it, vi } from 'vitest';
import { mount, press } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => undefined }), statusLog: { size: 0 } }));
vi.mock('../src/renderer/src/components/sftp/SftpView', () => ({ SftpView: () => null }));

const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let ssh: any; let store: any; let View: any; let h: any; let right: any; let RightPanel: any;
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const known: Record<string, unknown> = { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) };
  vi.stubGlobal('mc', new Proxy(known, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  ssh = (await load('sshStore')).useSshStore;
  store = await load('store');
  View = (await load('components/ssh/SshView')).SshView;
  right = await load('shell/rightPanelStore');
  ({ RightPanel } = await load('shell/RightPanel'));
  h = (await import('react')).createElement;
}, 120000);

it('closes the list of identities, then the editor, from its first opening on', async () => {
  store.useStore.setState((st: any) => ({ s: {
    ...st.s, libraryOpen: false,
    sshHosts: [{ id: 'w', label: 'w', address: '127.0.0.1', port: 22, username: '', createdAt: 1, updatedAt: 1 }],
    sshIdentities: [{ id: 'i', label: 'Deploy', username: 'deploy', createdAt: 1, updatedAt: 1 }],
  } }));
  right.useRightPanel.setState({ available: 1400, last: 'right', tab: null });
  const m = await mount(h('div', null, h(View), h(RightPanel)));
  await act(async () => ssh.setState({ viewOpen: true, viewActive: true, section: 'hosts', detail: { kind: 'host', hostId: 'w' } }));
  const field = document.querySelector<HTMLInputElement>('.right-panel [data-field="username"]')!;
  await act(async () => field.focus());
  expect(field.getAttribute('aria-expanded')).toBe('true');
  await press(field, 'Escape');
  expect([field.getAttribute('aria-expanded'), right.frameNow().view.detail?.title]).toEqual(['false', 'w']);
  await press(field, 'Escape');
  expect(right.frameNow().view.detail).toBeNull();
  await m.unmount();
});
