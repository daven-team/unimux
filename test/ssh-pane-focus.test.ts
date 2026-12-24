// @vitest-environment jsdom
// Closing the details pane of the SSH view gives the focus to its card in the next frame, but not when another pane opened by then.
import { readFileSync } from 'node:fs';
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
let ssh: any; let store: any; let view: any; let h: any;
const frames: (() => void)[] = [];
const observers = new Set<(entries: object[]) => void>();
beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', on: () => () => undefined, applyStateEdit: () => new Promise(() => undefined), loadSnapshot: () => new Promise(() => undefined) });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly heard: (entries: object[]) => void) {}
    observe() { observers.add(this.heard); }
    disconnect() { observers.delete(this.heard); }
  });
  ssh = await import(/* @vite-ignore */ `${base}sshStore`);
  store = await import(/* @vite-ignore */ `${base}store`);
  view = await import(/* @vite-ignore */ `${base}components/ssh/SshView`);
  ({ createElement: h } = await import('react'));
});
afterEach(() => { frames.length = 0; });

const host = (id: string) => ({ id, label: id, host: '127.0.0.1', port: 22, username: 'alice', auth: 'password', tags: [] });
const show = (hostId: string | null) => act(async () => ssh.useSshStore.setState({ viewOpen: true, viewActive: true, section: 'hosts', detail: hostId && { kind: 'host', hostId } }));
const close = () => act(async () => { document.querySelector<HTMLElement>('[data-testid="ssh-detail-close"]')!.click(); });
const nextFrame = () => act(async () => { for (const f of frames.splice(0)) f(); });

async function open() {
  await act(async () => store.useStore.setState((st: any) => ({ s: { ...st.s, sshHosts: [host('web-1'), host('web-2')] } })));
  const m = await mount(h(view.SshView));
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

it('takes the focus from a card it covers in a narrow view, so Esc still closes it', async () => {
  // jsdom has no container queries: this is what the narrow rule of ssh.css does.
  const style = document.head.appendChild(document.createElement('style'));
  try {
    const m = await open();
    await show(null);
    const card = document.querySelector<HTMLElement>('[data-host-id="web-1"]')!;
    card.focus();
    await show('web-1');
    expect(document.activeElement).toBe(card);
    await show(null);
    style.textContent = '.ssh-view-main { visibility: hidden; }';
    await show('web-1');
    const closeButton = document.querySelector<HTMLElement>('[data-testid="ssh-detail-close"]')!;
    expect(document.activeElement).toBe(closeButton);
    await press(closeButton, 'Escape');
    style.textContent = '';
    await nextFrame();
    expect(document.querySelector('[data-testid="ssh-detail"]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-host-id')).toBe('web-1');
    await m.unmount();
  } finally { style.remove(); }
});

it('takes the focus from a card when the view gets too narrow for both', async () => {
  const style = document.head.appendChild(document.createElement('style'));
  try {
    const m = await open();
    document.querySelector<HTMLElement>('[data-host-id="web-2"]')!.focus();
    style.textContent = '.ssh-view-main { visibility: hidden; }';
    await act(async () => { for (const heard of observers) heard([{ contentRect: { width: 320 } }]); });
    const closeButton = document.querySelector<HTMLElement>('[data-testid="ssh-detail-close"]')!;
    expect(document.activeElement).toBe(closeButton);
    await press(closeButton, 'Escape');
    expect(document.querySelector('[data-testid="ssh-detail"]')).toBeNull();
    await m.unmount();
    expect(observers.size).toBe(0);
  } finally { style.remove(); }
});

it('covers the list where there is no room for both', () => {
  const css = readFileSync('src/renderer/src/components/ssh/ssh.css', 'utf8');
  const at = css.indexOf('@container (max-width: 480px)');
  expect(at).toBeGreaterThan(css.indexOf('\n.ssh-view-detail {'));
  const narrow = css.slice(at).split('\n}')[0];
  expect(narrow).toContain('.ssh-view-main:has(+ .ssh-view-detail) { visibility: hidden; }');
  expect(narrow).toContain('.ssh-view-main + .ssh-view-detail { position: absolute; inset: 0; width: auto;');
  expect(css).toMatch(/\n\.ssh-view \{ position: relative;/);
});
