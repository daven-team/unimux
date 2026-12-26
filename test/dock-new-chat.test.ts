// @vitest-environment jsdom
// What the plus of the dock and a click on an agent without a chat do in the window (agent/wantedNewChat.ts), wherever the user left it.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
let h: any; let store: any; let ssh: any; let ui: any; let wanted: any; let menu: any; let Sidebar: any; let toasts: any;
let openNotice: (target: object) => void;
let mounted: Mounted | null = null;

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 48, 900);
  Element.prototype.scrollTo = vi.fn();
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = {
    platform: 'win32', features: async () => ({ agentMode: true }), on: () => () => undefined,
    chat: { visible: vi.fn(), list: async () => [], channels: { list: async () => [] } }, workflows: { runs: async () => [], list: async () => [] },
    providers: { list: async () => [], secretNames: async () => [] }, catalog: { list: async () => [] },
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (all, key: string) => all[key] ?? new Proxy(never, { get: () => never }) }));
  h = (await import('react')).createElement;
  store = await load('store');
  ssh = (await load('sshStore')).useSshStore;
  ui = (await load('agent/agentUi')).useAgentUi;
  wanted = await load('agent/wantedNewChat');
  menu = await load('ui/ContextMenu');
  toasts = await load('ui/Toast');
  ({ Sidebar } = await load('components/Sidebar'));
  ({ openNotice } = await load('openNotice'));
  await Promise.all([load('agent/AgentList'), load('agent/newChatMenu'), (await load('features')).loadFeatures()]);
}, 120_000);

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((done) => { setTimeout(done, 5); }); });
const project = (id: string) => ({ id, name: id, path: `C:\\${id}`, color: '#888', tabs: [], activeTabId: null, archive: [] });

beforeEach(async () => {
  toasts.clearToasts();
  ui.setState({ visibleThreadId: null, draft: null, selectedAgentRef: null });
  ssh.setState({ viewActive: false });
  store.setUi({ settingsActive: false, railView: null, sidebarView: 'agents' });
  store.update((s: any) => ({
    ...s, projects: [project('p'), project('q')], activeProjectId: 'p', sidebarCollapsed: false, settings: { ...s.settings, language: 'pl', appMode: 'agent' },
  }));
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => { menu.closeMenu(); wanted.forgetNewChat(); });
  await mounted?.unmount();
  mounted = null;
});
const show = async () => {
  mounted = await mount(h('div', null, h(Sidebar, { key: 's', resize: { width: 276, onResize: () => undefined, onFinish: () => undefined } }), h(menu.ContextMenuHost, { key: 'm' })));
  await settle();
};

const places: [string, () => void][] = [
  ['the databases on the left', () => store.setUi({ sidebarView: 'db' })],
  ['Git on the left', () => store.setUi({ sidebarView: 'git' })],
  ['Settings in front', () => store.setUi({ settingsActive: true, settingsTabOpen: true })],
  ['SSH in front', () => ssh.setState({ viewActive: true })],
  ['a page in front', () => store.setUi({ railView: 'schedule' })],
  ['the panel folded', () => store.update((s: any) => ({ ...s, sidebarCollapsed: true }))],
  ['the terminals', () => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } }))],
];
for (const [name, leave] of places) {
  it(`opens its menu at the plus of the list of agents with ${name}`, async () => {
    leave();
    await show();
    expect(q('list-new-agent')).toBeNull();
    await act(async () => openNotice({ kind: 'newChat' }));
    for (let i = 0; i < 100 && !q('list-new-agent'); i++) await settle();
    expect(q('list-new-agent')).not.toBeNull();
    expect([q('list-new')!.closest('[inert]'), store.getUi().settingsActive, ssh.getState().viewActive, store.getUi().sidebarView]).toEqual([null, false, false, 'agents']);
  });
}

it('forgets the menu when no list takes it, so none opens by itself later', async () => {
  vi.useFakeTimers();
  openNotice({ kind: 'newChat' });
  vi.advanceTimersByTime(5000);
  vi.useRealTimers();
  await show();
  expect(q('list-new-agent')).toBeNull();
});

it('opens a chat with an agent of a project in that project, and none when the project is gone', async () => {
  const draft = () => ui.getState().draft;
  openNotice({ kind: 'newChat', agentRef: 'project:q:Code_Reader' });
  await vi.waitFor(() => expect(draft()).toMatchObject({ agentRef: 'project:q:Code_Reader', projectId: 'q' }));
  ui.setState({ draft: null });
  openNotice({ kind: 'newChat', agentRef: 'project:gone:bada' });
  await settle();
  expect([draft(), store.getS().activeProjectId, toasts.toastRows().map(({ text }: { text: string }) => text)]).toEqual([null, 'q', ['Projektu tego agenta nie ma już w unimuxie']]);
});
