// @vitest-environment jsdom
/** What the small chat hands over opens in the main window, with the text that was not sent. */
import { act } from 'react';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
const waiting: object[] = [];
const thread = (id: string, projectId = 'p1') => ({ id, agentRef: 'builtin:claude', projectId, cwd: '', title: id, provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0 });
let ui: any; let content: any; let store: any; let host: any; let openHandover: () => Promise<void>;

beforeAll(async () => {
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = {
    platform: 'win32', features: async () => ({ agentMode: true }), on: () => () => undefined,
    chat: { visible: vi.fn(), draftThreads: async () => undefined, list: async () => [thread('t1'), thread('t2', 'p2')] },
    desk: { takeHandover: async () => waiting.splice(0) },
  };
  vi.stubGlobal('mc', new Proxy(known, { get: (all, key: string) => all[key] ?? new Proxy(never, { get: () => never }) }));
  ui = (await load('agent/chatUi')).useAgentUi;
  content = await load('agent/composerContent');
  store = await load('store');
  ({ openHandover } = await load('agent/fromDesk'));
  host = (await load('agent/chatHost')).chatHost();
  const project = (id: string) => ({ id, name: id, path: `C:/${id}`, color: '#888', tabs: [], archive: [], activeTabId: null });
  store.update((s: any) => ({ ...s, activeProjectId: 'p1', projects: [project('p1'), project('p2')] }));
}, 120_000);
beforeEach(() => ui.setState({ visibleThreadId: null, draft: null }));

const take = async (what: object) => { waiting.push(what); await act(openHandover); };
const unsent = { text: 'nie wysłane', attachments: [] };

it('opens the chat in its project and joins the text to what is written there', async () => {
  content.changeContent('t2', { text: 'już tu' });
  await take({ kind: 'thread', threadId: 't2', unsent });
  expect(ui.getState().visibleThreadId).toBe('t2');
  expect(store.getS()).toMatchObject({ activeProjectId: 'p2', settings: { appMode: 'agent' } });
  expect(content.contentOf('t2').text).toBe('nie wysłane\njuż tu');
});

it('opens an empty chat with its text, in the project it was begun in', async () => {
  await take({ kind: 'draft', agentRef: 'builtin:claude', projectId: 'p1', unsent });
  expect(ui.getState().draft).toMatchObject({ agentRef: 'builtin:claude', projectId: 'p1' });
  expect(store.getS().activeProjectId).toBe('p1');
  expect(content.contentOf('draft:builtin:claude:p1').text).toBe('nie wysłane');
});

it('does what the small window has no room for', async () => {
  const [openFile, openModelPicker, fixProvider] = [vi.spyOn(host, 'openFile').mockResolvedValue(undefined), vi.spyOn(host, 'openModelPicker').mockReturnValue(undefined), vi.spyOn(host, 'fixProvider').mockReturnValue(undefined)];
  await take({ kind: 'file', threadId: 't1', path: 'C:/p1/a.ts' });
  await take({ kind: 'model', threadId: 't1' });
  await take({ kind: 'fix', fix: 'signIn', provider: 'claude', at: { threadId: 't1' } });
  expect(ui.getState().visibleThreadId).toBe('t1');
  expect(openFile).toHaveBeenCalledWith('C:/p1/a.ts');
  expect(openModelPicker).toHaveBeenCalledWith('t1');
  expect(fixProvider).toHaveBeenCalledWith(expect.anything(), 'signIn', 'claude', expect.any(Function));
});

it('shows the chats of an agent, and the dialog of a new group', async () => {
  await take({ kind: 'chats', agentRef: 'builtin:claude' });
  expect(ui.getState()).toMatchObject({ visibleThreadId: 't1', selectedAgentRef: 'builtin:claude' });
  await take({ kind: 'newGroup' });
  expect((await load('agent/agentListUi')).useAgentListUi.getState().group).toEqual({ projectId: 'p1', channel: undefined });
});
