// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalHandoff } from '../src/shared/chat';
import { mount, type Mounted } from './helpers/dom';

const restartCell = vi.fn(); const resumeSession = vi.fn();
vi.mock('../src/renderer/src/actions', async (original) => ({ ...await original<object>(), restartCell, resumeSession }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let handover: any; let store: any; let threadIndex: any; let agentUi: any; let terminals: any; let Header: any; let MenuHost: any; let toastRows: any;
let mounted: Mounted;
let emitThreads: (change: { upserts: object[]; removed: string[] }) => void = () => undefined;
const openInTerminal = vi.fn(); const adoptCell = vi.fn(); const interrupt = vi.fn(); const killCellAndWait = vi.fn();

const thread = (extra: object = {}): any => ({
  id: 't1', agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:/p', title: 'Fix login', titleSource: 'user', provider: 'claude', model: null, providerSessionId: 's1',
  permission: 'ask', status: 'idle', createdAt: 5, updatedAt: 9, archived: false, unread: 0, needsYou: false, ...extra,
});
const handoff = (extra: object = {}): TerminalHandoff => ({ cellCommand: 'resume', provider: 'claude', sessionId: 's1', cwd: 'C:/p', ...extra });
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement;
const settings = () => store.getS().settings;
const dialog = () => store.getUi().dialog;
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const tell = (extra: object) => emitThreads({ upserts: [thread(extra)], removed: [] });

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(window, {
    mc: {
      platform: 'win32',
      features: async () => ({ agentMode: true }),
      on: (channel: string, cb: typeof emitThreads) => { if (channel === 'chat:threads') emitThreads = cb; return () => undefined; },
      chat: { openInTerminal, adoptCell, interrupt, visible: vi.fn(), models: async () => ({ source: 'none', models: [] }), list: async () => [], read: async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } }) },
      applyStateEdit: () => new Promise(() => undefined),
      killCellAndWait,
    },
  });
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  handover = await load('agent/handover');
  store = await load('store');
  threadIndex = await load('agent/threadIndex');
  agentUi = await load('agent/agentUi');
  ({ terminals } = await load('terminals/TerminalManager'));
  ({ ChatHeader: Header } = await load('agent/ChatHeader'));
  ({ ContextMenuHost: MenuHost } = await load('ui/ContextMenu'));
  ({ toastRows } = await load('ui/Toast'));
  await (await load('features')).loadFeatures();
  await threadIndex.initThreadIndex();
});
beforeEach(async () => {
  for (const f of [restartCell, resumeSession, openInTerminal, adoptCell]) f.mockReset();
  interrupt.mockReset().mockResolvedValue({ ok: true });
  killCellAndWait.mockReset().mockResolvedValue(undefined);
  vi.spyOn(terminals, 'ended').mockReset();
  const cell = { id: 'c1', profileId: 'claude', session: { cli: 'claude', id: 's1' } };
  const layout = { columns: 1, rows: 1, areas: [{ x: 0, y: 0, w: 1, h: 1 }] };
  store.update((s: any) => ({
    ...s,
    settings: { ...s.settings, language: 'en', appMode: 'agent', agentMode: undefined },
    projects: [{ id: 'p', name: 'P', path: 'C:\\p', tabs: [{ id: 'tab', name: 'Grid', layout, cells: [cell] }], activeTabId: 'tab', archive: [] }],
    activeProjectId: 'p',
  }));
  store.setUi({ statuses: {}, cellNotices: {}, dialog: null });
  tell({ status: 'idle' });
  mounted = await mount(React.createElement('div'));
});
afterEach(() => mounted.unmount());

describe('hand-over between chat and terminal', () => {
  it('is offered for Claude and Codex only', () => {
    expect([handover.canHandOver('claude'), handover.canHandOver('codex'), handover.canHandOver('gemini')]).toEqual([true, true, false]);
  });

  it('resumes the same session in the thread folder', () => {
    const info = handover.handoffSessionInfo({ cellCommand: 'resume', provider: 'codex', sessionId: 's1', cwd: 'C:/p' }, { title: 'Fix login', createdAt: 5, updatedAt: 9 } as never);
    expect(info).toEqual({ cli: 'codex', id: 's1', cwd: 'C:/p', title: 'Fix login', startedAt: 5, updatedAt: 9 });
  });

  it('keeps the catalog agent of the thread; a built-in one is the profile of the cell', () => {
    expect(handover.handoffSessionInfo(handoff(), thread({ agentRef: 'unimux:reviewer' })).agentRef).toBe('unimux:reviewer');
    expect(handover.handoffSessionInfo(handoff(), thread())).not.toHaveProperty('agentRef');
    // A title unimux made of its own words is told as what it is about.
    expect(handover.handoffSessionInfo(handoff(), thread({ title: 'unimux: wait "CI"...', titleSource: 'auto' })).title).toBe('CI');
  });

  it('opens a cell in the folder of the thread and leaves Agent mode', async () => {
    openInTerminal.mockResolvedValue({ ok: true, handoff: handoff() });
    await handover.openInTerminal(thread());
    expect(resumeSession).toHaveBeenLastCalledWith(expect.objectContaining({ id: 's1' }), 'newCell', undefined);
    expect(settings().appMode).toBe('cli');
    openInTerminal.mockResolvedValue({ ok: true, handoff: handoff({ cwd: 'C:/p/app' }) });
    await handover.openInTerminal(thread());
    expect(resumeSession).toHaveBeenLastCalledWith(expect.anything(), 'newCell', 'C:/p/app');
    openInTerminal.mockResolvedValue({ ok: true, handoff: handoff({ cwd: 'C:/wt' }) });
    await handover.openInTerminal(thread({ worktree: { path: 'C:/wt', branch: 'mc/x' } }));
    expect(resumeSession).toHaveBeenLastCalledWith(expect.objectContaining({ worktree: { path: 'C:/wt', branch: 'mc/x', label: 'mc/x', exists: true } }), 'newCell', undefined);
  });

  it('waits for the end of a running turn when the user wants that', async () => {
    tell({ status: 'working' });
    openInTerminal.mockResolvedValueOnce({ ok: false, code: 'busy' }).mockResolvedValue({ ok: true, handoff: handoff() });
    const done = handover.openInTerminal(thread());
    await settle();
    expect(dialog()).toMatchObject({ title: 'The agent is working', actions: [{ value: 'wait' }, { value: 'interrupt' }] });
    dialog().onChoose('wait');
    await settle(200);
    expect(openInTerminal).toHaveBeenCalledTimes(1);
    tell({ status: 'idle' });
    await done;
    expect(resumeSession).toHaveBeenCalledTimes(1);
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('interrupts the turn, and a cancelled question changes nothing', async () => {
    openInTerminal.mockResolvedValueOnce({ ok: false, code: 'busy' }).mockResolvedValue({ ok: true, handoff: handoff() });
    const done = handover.openInTerminal(thread());
    await settle();
    dialog().onChoose('interrupt');
    await done;
    expect(interrupt).toHaveBeenCalledWith('t1');
    expect(resumeSession).toHaveBeenCalledTimes(1);

    openInTerminal.mockResolvedValue({ ok: false, code: 'busy' });
    const cancelled = handover.openInTerminal(thread());
    await settle();
    dialog().onChoose(null);
    await cancelled;
    expect([interrupt, resumeSession].map((f) => f.mock.calls.length)).toEqual([1, 1]);
  });

  it('a second click takes over from one that waits', async () => {
    tell({ status: 'working' });
    openInTerminal.mockResolvedValue({ ok: false, code: 'busy' });
    const first = handover.openInTerminal(thread());
    await settle();
    dialog().onChoose('wait');
    const second = handover.openInTerminal(thread());
    await settle();
    dialog().onChoose('wait');
    openInTerminal.mockResolvedValue({ ok: true, handoff: handoff() });
    await settle(200);
    tell({ status: 'idle' });
    await Promise.all([first, second]);
    expect(resumeSession).toHaveBeenCalledTimes(1);
  });

  it('goes on with a cell in the chat', async () => {
    store.setUi({ statuses: { c1: 'working' } });
    store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode: 'cli' } }));
    adoptCell.mockResolvedValue({ ok: true, thread: thread({ id: 't2' }) });
    const cancelled = handover.openCellAsChat('c1');
    dialog().onChoose(null);
    await cancelled;
    expect(killCellAndWait).not.toHaveBeenCalled();

    const done = handover.openCellAsChat('c1');
    dialog().onChoose('open');
    await done;
    expect(killCellAndWait.mock.invocationCallOrder[0]).toBeLessThan(adoptCell.mock.invocationCallOrder[0]);
    expect(adoptCell).toHaveBeenCalledWith('c1');
    expect(terminals.ended).toHaveBeenCalledWith('c1', 0);
    expect(store.getUi().cellNotices.c1).toBe('Conversation moved to Agent mode');
    expect([settings().appMode, agentUi.useAgentUi.getState().visibleThreadId]).toEqual(['agent', 't2']);
  });

  it('gives the conversation back to the cell when the chat cannot take it', async () => {
    store.setUi({ statuses: { c1: 'idle' } });
    adoptCell.mockResolvedValue({ ok: false, code: 'capReached' });
    await handover.openCellAsChat('c1');
    expect(restartCell).toHaveBeenCalledWith('c1', 'resume');
    expect(JSON.stringify(toastRows())).toContain('Live session limit reached');
  });

  it('is in the menu of a chat once there is a session', async () => {
    const show = async (t: object) => {
      await mounted.rerender(React.createElement('div', null, React.createElement(Header, { thread: t, draft: null }), React.createElement(MenuHost)));
      await act(async () => { q('chat-header-menu').click(); });
    };
    await show(thread({ id: 'a', provider: 'gemini', agentRef: 'builtin:gemini' }));
    expect(q('chat-open-terminal')).toBeNull();
    await show(thread({ id: 'b', providerSessionId: undefined }));
    expect(q('chat-open-terminal').getAttribute('aria-disabled')).toBe('true');
    openInTerminal.mockResolvedValue({ ok: true, handoff: handoff() });
    await show(thread());
    await act(async () => { q('chat-open-terminal').click(); });
    expect(openInTerminal).toHaveBeenCalledWith('t1');
    expect(resumeSession).toHaveBeenCalledTimes(1);
  });
});
