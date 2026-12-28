// @vitest-environment jsdom
/** What the small chat hands over opens in the main window, with the text that was not sent. */
import { act } from 'react';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({ terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }) }));

const src = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ src + path);
const waiting: object[] = [];
const [resolveLink, revealPath] = [vi.fn(), vi.fn()];
const thread = (id: string, projectId = 'p1') => ({ id, agentRef: 'builtin:claude', projectId, cwd: '', title: id, provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0 });
let ui: any; let content: any; let store: any; let host: any; let openHandover: () => Promise<void>;

beforeAll(async () => {
  const never = () => new Promise(() => undefined);
  const known: Record<string, unknown> = {
    platform: 'win32', features: async () => ({ agentMode: true }), on: () => () => undefined,
    revealPath,
    chat: { visible: vi.fn(), resolveLink, onEvents: vi.fn(), draftThreads: async () => undefined, list: async () => [thread('t1'), thread('t2', 'p2')] },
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

it('shows the chats of an agent beside the one the user was in, with its text, and asks with whom a new group begins', async () => {
  await take({ kind: 'chats', agentRef: 'builtin:claude', at: { threadId: 't2' }, unsent: { text: 'dalej', attachments: [] } });
  expect(ui.getState()).toMatchObject({ visibleThreadId: 't2', selectedAgentRef: 'builtin:claude' });
  expect(content.contentOf('t2').text).toContain('dalej');
  store.setUi({ settingsActive: true });
  await take({ kind: 'chats', agentRef: 'builtin:claude' });
  expect(store.getUi().settingsActive).toBe(false);
  await take({ kind: 'newGroup' });
  const wanted = await load('agent/wantedNewChat');
  let seen: unknown;
  const { createElement } = await import('react');
  const { mount } = await import('./helpers/dom');
  const mounted = await mount(createElement(() => { seen = wanted.useNewChatWanted(); return null; }));
  expect(seen).toBe('group');
  await mounted.unmount();
});

it('opens the page of a new agent, the same as the button over the list', async () => {
  await take({ kind: 'newAgent' });
  await vi.waitFor(() => expect(ui.getState().newAgentIn).toBe(store.getS().activeProjectId));
  ui.setState({ newAgentIn: null });
});

it('sends what was sent there, but nothing that would take along what was begun here', async () => {
  await take({ kind: 'draft', agentRef: 'builtin:codex', projectId: 'p1', unsent: { ...unsent, goes: true } });
  expect(content.contentOf('draft:builtin:codex:p1')).toMatchObject({ text: 'nie wysłane', goes: true });
  content.changeContent('draft:builtin:gemini:p1', { text: 'moje' });
  await take({ kind: 'draft', agentRef: 'builtin:gemini', projectId: 'p1', unsent: { ...unsent, goes: true } });
  expect(content.contentOf('draft:builtin:gemini:p1').goes).toBeUndefined();
  expect(content.contentOf('draft:builtin:gemini:p1').text).toBe('nie wysłane\nmoje');
});

it('finds a linked file itself and asks before it shows one outside the project', async () => {
  resolveLink.mockResolvedValueOnce({ ok: true, target: { kind: 'outside', path: 'C:/inny/a.txt' } });
  const confirm = vi.spyOn(await load('ui/ConfirmDialog'), 'requestConfirm').mockResolvedValue(true);
  await take({ kind: 'link', threadId: 't1', address: '../inny/a.txt' });
  expect(resolveLink).toHaveBeenCalledWith('t1', '../inny/a.txt');
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(revealPath).toHaveBeenCalledWith('C:/inny/a.txt');
});

it('takes over the answers that were begun there and keeps those of here to other questions', async () => {
  const drafts = await load('agent/questionDraft');
  const questions = [{ id: 'one', text: 'A?' }, { id: 'two', text: 'B?' }];
  const key = drafts.draftKey('t1', questions);
  const answer = (own: string) => ({ picked: [], own, isOwn: true });
  drafts.keepDraft(key, questions, { step: 0, answers: { two: answer('stąd') } });
  await take({ kind: 'thread', threadId: 't1', unsent: { text: '', attachments: [], answers: { [key]: { step: 1, answers: { one: answer('stamtąd') } } } } });
  expect(drafts.draftFor(key)).toEqual({ step: 1, answers: { one: answer('stamtąd'), two: answer('stąd') } });
});
