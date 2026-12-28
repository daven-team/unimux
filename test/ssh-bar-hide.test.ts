// @vitest-environment jsdom
// The bar of an SSH cell hides itself with the menu that hid it, so the toast has the way back.
import { act } from 'react';
import { beforeAll, expect, it, vi } from 'vitest';
import { mount } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/${path}`);
let react: any; let store: any; let sshStore: any; let barStore: any; let Bar: any; let Menu: any; let toasts: any;

beforeAll(async () => {
  vi.stubGlobal('mc', new Proxy({ platform: 'win32', on: () => () => undefined } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => new Promise(() => undefined)) }));
  const observer = class { observe() {} disconnect() {} unobserve() {} };
  vi.stubGlobal('ResizeObserver', observer);
  // Everything is on the screen.
  vi.stubGlobal('IntersectionObserver', class extends observer { constructor(readonly seen: (entries: unknown[]) => void) { super(); } observe() { this.seen([{ isIntersecting: true }]); } });
  Object.defineProperty(navigator, 'languages', { value: ['pl'], configurable: true });
  react = await import('react');
  store = await load('store');
  sshStore = await load('sshStore');
  barStore = await load('sshBar');
  ({ SshStatusBar: Bar } = await load('components/ssh/SshStatusBar'));
  ({ ContextMenuHost: Menu } = await load('ui/ContextMenu'));
  toasts = await load('ui/Toast');
}, 60_000);

it('says where a hidden bar is and brings it back at once', async () => {
  const cell = { id: 'c', profileId: 'claude', cwd: '', name: 'web', ssh: { hostId: 'h' } };
  store.update((s: any) => ({ ...s, projects: [{ id: 'p', name: 'P', path: '', color: '', activeTabId: 't', tabs: [{ id: 't', name: 'T', layout: '1x1', cells: [cell] }] }] }));
  sshStore.useSshStore.getState().setSession({ cellId: 'c', hostId: 'h', phase: 'connected', since: 1 });
  barStore.useSshBarStore.setState({ bars: { c: { track: { at: 1, sample: { host: 'web', disks: [], who: [] }, cpuHistory: [] }, failures: 0, stopped: false } } });
  const Shown = () => react.createElement(Bar, { cell: store.useStore((st: any) => st.s.projects[0].tabs[0].cells[0]) });
  const view = await mount(react.createElement(react.Fragment, null, react.createElement(Shown), react.createElement(Menu)));
  const bar = () => document.querySelector('[data-testid="ssh-bar"]');
  for (const [entry, isHidden] of [
    ['Ukryj pasek w tej komórce', () => store.getS().projects[0].tabs[0].cells[0].sshBarHidden === true],
    ['Ukryj pasek we wszystkich komórkach SSH', () => store.getS().settings.sshStatusBar === false],
  ] as const) {
    await act(async () => bar()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find((el) => el.textContent === entry)!.click());
    expect([isHidden(), bar()], entry).toEqual([true, null]);
    const { text, action } = toasts.toastRows().at(-1);
    expect([text, action.label]).toEqual(['Pasek ukryty. Przywrócisz go w Ustawienia > Zaawansowane > Inne zmienione ustawienia.', 'Cofnij']);
    await act(async () => action.onClick());
    expect([isHidden(), bar() !== null], entry).toEqual([false, true]);
    toasts.clearToasts();
  }
  await view.unmount();
});

it('reads nothing while Settings lie over the window', async () => {
  const { terminals } = await load('terminals/TerminalManager');
  const read = vi.spyOn(terminals, 'sshStats').mockImplementation(() => new Promise(() => undefined));
  const cell = { id: 'covered', profileId: 'claude', cwd: '', name: 'web', ssh: { hostId: 'h' } };
  sshStore.useSshStore.getState().setSession({ cellId: 'covered', hostId: 'h', phase: 'connected', since: 1 });
  store.setUi({ settingsActive: true });
  const view = await mount(react.createElement(Bar, { cell }));
  // The first read comes with a timer of 0 ms.
  await new Promise((done) => setTimeout(done, 20));
  expect(read).not.toHaveBeenCalled();
  await act(async () => store.setUi({ settingsActive: false }));
  await vi.waitFor(() => expect(read).toHaveBeenCalled());
  await view.unmount();
});
