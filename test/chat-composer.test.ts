// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentTransportOf, composerKey, dropText, moveQueued, moveQueuedTo, pasteText, recalledText, removeQueued, seesPictures, splitDrop, startsWithMention,
} from '../src/renderer/src/agent/composerLogic';
import { ChatRequestError } from '../src/renderer/src/agent/chatErrors';
import { contentOf } from '../src/renderer/src/agent/composerContent';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { QueuedMessage, ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

const dictation = vi.hoisted(() => ({ startDictation: vi.fn(), finishDictation: vi.fn(async () => {}), cancelDictation: vi.fn() }));
vi.mock('../src/renderer/src/agent/voice/dictation', () => dictation);

const k = (key: string, shiftKey = false, isComposing = false) => ({ key, shiftKey, isComposing });
const caps = { steer: true, interrupt: true, resume: true, fork: true, models: true, approvals: true, usage: true, limits: true, setMode: false };

describe('composer', () => {
  it('maps keys', () => {
    expect(composerKey(k('Enter'), { text: 'x', history: [] })).toBe('send');
    expect(composerKey(k('Enter', true), { text: 'x', history: [] })).toBe('newline');
    expect(composerKey(k('Enter', false, true), { text: 'x', history: [] })).toBe('none');
    expect(composerKey(k('Enter'), { text: '   ', history: [] })).toBe('none');
    expect(composerKey(k('Enter'), { text: '', history: [], attachments: [{ kind: 'image', path: 'a.png', mime: 'image/png' }] })).toBe('send');
    expect(composerKey(k('ArrowUp'), { text: '', history: ['last'] })).toBe('recall');
    expect(composerKey(k('ArrowUp'), { text: '', history: [] })).toBe('none');
    expect(composerKey(k('ArrowUp'), { text: 'typing', history: ['last'] })).toBe('none');
    expect(composerKey(k('/'), { text: '', history: [] })).toBe('slash');
    expect(composerKey(k('/'), { text: 'a', history: [] })).toBe('none');
  });
  it('recalls older texts one by one', () => {
    expect(recalledText(['a', 'b'], '')).toBe('b');
    expect(recalledText(['a', 'b'], 'b')).toBe('a');
    expect(recalledText(['a', 'b'], 'a')).toBeNull();
    expect(recalledText(['a', 'b\nc'], 'b\nc')).toBeNull();
  });
  it('sends later with Ctrl, only when there is something to send', () => {
    const later = { ...k('Enter'), isMod: true };
    expect(composerKey(later, { text: 'x', history: [] })).toBe('sendLater');
    expect(composerKey(later, { text: ' ', history: [], isAdding: true })).toBe('sendLater');
    expect(composerKey(later, { text: ' ', history: [] })).toBe('none');
    expect(composerKey({ ...later, shiftKey: true }, { text: 'x', history: [] })).toBe('newline');
  });
  it('sends with Ctrl+Enter once the user wants Enter for a new line', () => {
    const says = (shiftKey: boolean, isMod: boolean) => composerKey({ ...k('Enter', shiftKey), isMod }, { text: 'x', history: [] }, 'modEnter');
    expect([says(false, false), says(true, false), says(false, true), says(true, true)]).toEqual(['newline', 'newline', 'send', 'sendLater']);
    expect(composerKey({ ...k('Enter'), isMod: true }, { text: ' ', history: [] }, 'modEnter')).toBe('none');
  });
  it('turns dropped files into Claude mentions and pictures', () => {
    const files = [
      { kind: 'file' as const, abs: 'C:\\p\\src\\a b.ts', size: 10 },
      { kind: 'file' as const, abs: 'C:\\p\\ok.PNG', size: null },
      { kind: 'dir' as const, abs: 'C:\\p\\docs', size: null },
    ];
    const { pictures, others } = splitDrop(files, true);
    expect(pictures).toEqual([files[1]]);
    expect(dropText(others, { transport: 'claude-stream-json', cwd: 'C:\\p', platform: 'win32', shell: 'powershell' }).text).toBe('@"src/a b.ts" @docs/ ');
    // An agent that sees nothing gets every path, one that has not said so may get the picture.
    expect(splitDrop(files, false).pictures).toEqual([]);
    expect(splitDrop(files, null).pictures).toEqual([files[1]]);
  });
  it('knows whether an agent sees pictures', () => {
    expect(seesPictures('claude-stream-json', null)).toBe(true);
    expect(seesPictures('pi-rpc', caps)).toBe(true);
    expect(seesPictures('acp', caps)).toBeNull();
    expect(seesPictures('acp', { ...caps, images: false })).toBe(false);
    expect(seesPictures('acp', { ...caps, images: true })).toBe(true);
  });
  it('knows a message that may be for the members of a channel', () => {
    expect(['@codex look', ' @a, @b go', '@all x'].every(startsWithMention)).toBe(true);
    expect(['look @codex', '@ codex', ''].some(startsWithMention)).toBe(false);
  });
  it('knows how the agent of a thread is reached', () => {
    expect(agentTransportOf('claude')).toBe('claude-stream-json');
    expect(agentTransportOf('custom-mine')).toBe('acp');
    expect(agentTransportOf('gone')).toBeNull();
  });
  it('pastes over the selection', () => {
    expect(pasteText('one two', 4, 7, 'three')).toEqual({ text: 'one three', caret: 9 });
  });
  it('reorders and removes queued messages', () => {
    const q = [{ id: 'a', text: 'A', attachments: [], createdAt: 1 }, { id: 'b', text: 'B', attachments: [], createdAt: 2 }];
    expect(moveQueued(q, 'b', -1).map((m) => m.id)).toEqual(['b', 'a']);
    expect(moveQueued(q, 'a', -1).map((m) => m.id)).toEqual(['a', 'b']);
    expect(removeQueued(q, 'a').map((m) => m.id)).toEqual(['b']);
    const three = [...q, { id: 'c', text: 'C', attachments: [], createdAt: 3 }];
    expect([moveQueuedTo(three, 'a', 2), moveQueuedTo(three, 'c', 0), moveQueuedTo(three, 'gone', 0)].map((all) => all.map((m) => m.id).join(''))).toEqual(['bca', 'cab', 'abc']);
  });
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let ContextMenuHost: any; let MediaViewerHost: any; let Composer: any; let store: any; let chatTarget: any; let threadIndex: any; let voice: any; let speech: any; let toastRows: any; let archiveThread: any;
let mounted: Mounted;
let threadId = '';
let threads = 0;
let seq = 0;
const frames: Array<() => void> = [];
const listeners: Record<string, (change: unknown) => void> = {};
const send = vi.fn(); const setQueue = vi.fn(); const sendQueued = vi.fn(); const holdQueued = vi.fn(); const interrupt = vi.fn(); const onFirstSend = vi.fn(); const branches = vi.fn(); const archive = vi.fn();
const media = { add: vi.fn(), addPath: vi.fn(), remove: vi.fn(), read: vi.fn(), saveToProject: vi.fn() };
const skills = vi.fn(); const compact = vi.fn();
/** A picture as the message has it. */
const picture = (path: string, more: object = {}) => ({ kind: 'image', path, mime: 'image/png', media: expect.objectContaining({ kind: 'image' }), draft: expect.any(String), ...more });
let pictures = 0;
const chosen = ['C:\\p\\chosen.png'];
const kept = (name: string, more: object = {}) => ({
  ok: true, media: { id: `m${++pictures}`, name, mime: 'image/png', size: 10, sha256: '0', width: 4, height: 3, kind: 'image', origin: 'user', ...more },
});

beforeAll(async () => {
  Object.assign(window, {
    mc: {
      platform: 'win32',
      features: async () => ({ agentMode: true }),
      on: (channel: string, cb: (change: unknown) => void) => { listeners[channel] = cb; return () => {}; },
      chat: { media, compact, send, setQueue, sendQueued, holdQueued, interrupt, archive, visible: vi.fn(), read: vi.fn(), list: async () => [] },
      applyStateEdit: () => new Promise(() => undefined),
      git: { branches },
      skills: { list: skills },
      openFilesDialog: async () => chosen,
      pathsForFiles: async (files: File[]) => files.map((f) => `C:\\p\\${f.name}`),
      pathKinds: async (paths: string[]) => paths.map((p) => (p.endsWith('gone.ts') ? null : p.endsWith('docs') ? 'dir' : 'file')),
    },
  });
  Object.assign(URL, { createObjectURL: () => 'blob:picture', revokeObjectURL: () => undefined });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + ahead);
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  ({ Composer } = await load('agent/Composer'));
  ({ ContextMenuHost } = await load('ui/ContextMenu'));
  ({ MediaViewerHost } = await load('agent/MediaViewer'));
  ({ archiveThread } = await load('agent/agentUi'));
  store = await load('store');
  chatTarget = await load('library/chatTarget');
  voice = (await load('agent/voice/voiceState')).useVoice;
  speech = { ...await load('agent/sendMessage'), ...await load('agent/composerInsert') };
  threadIndex = await load('agent/threadIndex');
  ({ toastRows } = await load('ui/Toast'));
  await (await load('features')).loadFeatures();
  await threadIndex.initThreadIndex();
  store.update((s: any) => ({
    ...s,
    settings: { ...s.settings, language: 'en', agentModeNoticeSeen: true, appMode: 'agent' },
    projects: [{ ...s.projects[0], id: 'p', name: 'P', path: 'C:\\p', tabs: [] }],
    activeProjectId: 'p',
    snippets: [
      { id: 's1', name: 'Review', text: 'review {{branch}} in {{path}} ({{project}})', autoSend: true },
      { id: 's2', name: 'Tests', text: 'run the tests', autoSend: false },
      { id: 's3', name: 'Elsewhere', text: 'x', autoSend: false, projectId: 'other' },
    ],
  }));
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
});

const thread = (id: string) => ({
  id, agentRef: 'builtin:claude', projectId: 'p', cwd: 'C:\\wt', worktree: { path: 'C:\\wt', branch: 'b' }, title: `Title ${id}`, provider: 'claude',
  model: null, permission: 'ask', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false,
});
const element = (props: object) => React.createElement(React.Fragment, null, React.createElement(Composer, { threadId: null, draft: null, onFirstSend, ...props }), React.createElement(MediaViewerHost), React.createElement(ContextMenuHost));
async function show(id: string): Promise<void> {
  threadId = id;
  vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
  await act(async () => {
    listeners['chat:threads']({ upserts: [thread(id)], removed: [] });
    await chatWire().setVisible(id);
  });
}
beforeEach(async () => {
  // What was sent in the test before was not sent a moment ago.
  ahead += 1000;
  for (const f of [send, setQueue, sendQueued, holdQueued, interrupt, archive]) f.mockReset().mockResolvedValue({ ok: true });
  onFirstSend.mockReset().mockResolvedValue('new');
  branches.mockReset().mockResolvedValue({ ok: true, data: [{ name: 'feature', current: true, remote: false }] });
  media.add.mockReset().mockImplementation(async (_owner, _bytes, name) => kept(name));
  media.addPath.mockReset().mockImplementation(async (_owner, path) => kept(path.split('\\').pop(), { sourcePath: path }));
  media.remove.mockReset().mockResolvedValue({ ok: true, removed: true });
  media.read.mockReset().mockResolvedValue({ ok: true, media: {}, data: new Uint8Array([1]) });
  media.saveToProject.mockReset().mockImplementation(async (_owner, id) => ({ ok: true, path: `C:\\wt\\${id}.png` }));
  skills.mockReset().mockResolvedValue([]);
  compact.mockReset().mockResolvedValue({ ok: true });
  await show(`c${++threads}`);
  mounted = await mount(element({ threadId }));
});
afterEach(() => mounted.unmount());

const push = (...events: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId, events }] });
  for (const f of frames.splice(0)) f();
});
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const field = () => q('chat-composer') as HTMLTextAreaElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const write = async (text: string) => { await act(async () => field().focus()); await typeInto(field(), text); };
/** The clock runs ahead of the real one by this. */
let ahead = 0;
const STOPPING = 'Stopping';
/** What the button that stops says while it stops. */
const stopSays = () => (q('chat-stop').getAttribute('aria-label') === STOPPING ? STOPPING : '');
/** The names in the menu of the plus. */
const plus = async () => {
  await click(q('chat-add'));
  const names = [...q('context-menu').querySelectorAll('[role^="menuitem"]')].map((el) => el.textContent);
  await press(q('context-menu').querySelector('[role^="menuitem"]')!, 'Escape');
  return names;
};
const input = (text: string, attachments: object[] = []) => ({ text, attachments });
const work = (steer = true) => push(
  { type: 'sessionReady', providerSessionId: 's', model: null, cwd: 'C:\\wt', capabilities: { ...caps, steer } },
  { type: 'turnStarted', turnId: `${threadId}:1`, origin: 'user' },
);
const message = (id: string): QueuedMessage => ({ id, text: id.toUpperCase(), attachments: [], createdAt: 1 });
const queued = (...ids: string[]) => push({ type: 'queueChanged', items: ids.map(message) });
const queueRows = () => [...document.querySelectorAll('.chat-queue__text')].map((el) => el.textContent);
const drop = (files: File[]) => act(async () => {
  const e = new Event('drop', { bubbles: true, cancelable: true });
  Object.assign(e, { dataTransfer: { types: ['Files'], files, getData: () => '' } });
  field().dispatchEvent(e);
});
const file = (name: string, size = 10) => Object.defineProperty(new File([], name), 'size', { value: size });

describe('composer of a thread', () => {
  it('sends with Enter and recalls what was sent', async () => {
    expect((q('chat-send') as HTMLButtonElement).disabled).toBe(true);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await write('first ');
    await press(field(), 'Enter', { shiftKey: true });
    await press(field(), 'Enter', { isComposing: true });
    await press(field(), 'Enter', { keyCode: 229 } as KeyboardEventInit);
    expect(send).not.toHaveBeenCalled();
    await press(field(), 'Enter');
    expect(send.mock.calls).toEqual([[threadId, input('first'), 'steer']]);
    expect(field().value).toBe('');
    await write('second');
    await click(q('chat-send'));
    expect(document.activeElement).toBe(field());
    await press(field(), 'ArrowUp');
    expect(field().value).toBe('second');
    await press(field(), 'ArrowUp');
    expect(field().value).toBe('first');
  });

  it('recalls what the user wrote before this run, not what automations wrote', async () => {
    const turn = (n: number, origin: 'user' | 'queue' | 'routine', text: string): ThreadEvent[] => [
      { type: 'turnStarted', turnId: `${threadId}:${n}`, origin },
      { type: 'userMessage', itemId: `${threadId}:${n}:0`, text, attachments: [] },
      { type: 'turnEnded', turnId: `${threadId}:${n}`, status: { status: 'completed' }, durationMs: 1 },
    ];
    const [begun, said, ended] = turn(4, 'routine', 'digest');
    await push(...turn(1, 'user', 'mine'), ...turn(2, 'queue', 'queued'), ...turn(3, 'routine', 'nightly'));
    // A message to the members of a channel has no turn of its own, and may come while an automation works.
    await push({ type: 'userMessage', itemId: 'x', text: '@a go', attachments: [] });
    await push(begun, said, { type: 'userMessage', itemId: `${threadId}:4:1`, text: '@b go', attachments: [] }, ended);
    // A turn that an automation began and that broke off before its message.
    await push(begun, ended, { type: 'userMessage', itemId: 'y', text: '@c go', attachments: [] });
    await act(async () => field().focus());
    for (const text of ['@c go', '@b go', '@a go', 'queued', 'mine', 'mine']) {
      await press(field(), 'ArrowUp');
      expect(field().value).toBe(text);
    }
  });

  it('gives a message back that could not be sent, above what was typed since', async () => {
    let answer = (_: unknown) => {};
    send.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await write('lost');
    await press(field(), 'Enter');
    await write('next');
    await act(async () => answer({ ok: false, code: 'failed', message: 'no way' }));
    expect(field().value).toBe('lost\nnext');
    // The words of the service wait behind a click.
    expect(q('chat-failure').textContent).toBe('Something went wrongSzczegóły');
    await click(q('chat-failure').querySelector('[aria-expanded]')!);
    expect(q('chat-failure').textContent).toContain('no way');
    await press(field(), 'Enter');
    expect(q('chat-failure')).toBeNull();
  });

  it('keeps the message when the user does not trust the folder', async () => {
    send.mockResolvedValueOnce({ ok: false, code: 'folderUntrusted', message: 'x', key: 'x', folder: { path: 'C:\\wt', files: [] } });
    await write('hello');
    await press(field(), 'Enter');
    expect([field().value, field().readOnly]).toEqual(['', true]);
    const { useFirstSendCards } = await import(/* @vite-ignore */ `${src}agent/firstSend`);
    await act(async () => useFirstSendCards.getState()[threadId]!.answer(false));
    expect([field().value, field().readOnly]).toEqual(['hello', false]);
    // The user knows why: they said so.
    expect(q('chat-failure')).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('offers what puts the provider right, and can be put away', async () => {
    send.mockResolvedValueOnce({ ok: false, code: 'notInstalled', message: 'claude is not installed' });
    await write('hello');
    await press(field(), 'Enter');
    expect(q('chat-failure').textContent).toBe('Claude Code is not installed.Install');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('chat-provider-install'));
    expect(store.useStore.getState().ui.install).toMatchObject({ cli: 'claude' });
    store.setUi({ install: null });
    await click(q('chat-failure').querySelector('[aria-label="Zamknij"]')!);
    expect(q('chat-failure')).toBeNull();
    expect(field().value).toBe('hello');
  });

  it('keeps a half-typed message with its thread', async () => {
    const first = threadId;
    await write('half');
    await show(`c${++threads}`);
    await mounted.rerender(element({ threadId }));
    expect(field().value).toBe('');
    await mounted.rerender(element({ threadId: first }));
    expect(field().value).toBe('half');
    expect(field().selectionStart).toBe(4);
  });

  it('has one button: it sends, and stops while the agent works and nothing is written', async () => {
    const buttons = () => ['chat-send', 'chat-stop'].filter((id) => q(id) !== null);
    expect([buttons(), field().placeholder, field().getAttribute('aria-label')]).toEqual([['chat-send'], 'Write to Claude Code', 'Write to Claude Code']);
    await work();
    expect(buttons()).toEqual(['chat-stop']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    // Both can be meant: the one that stops stands beside it, and quietly.
    await write('a');
    expect([buttons(), q('chat-stop').matches('.ui-button--ghost')]).toEqual([['chat-send', 'chat-stop'], true]);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await write('');
    ahead += 1000;
    await click(q('chat-stop'));
    expect(interrupt).toHaveBeenCalledWith(threadId);
    await push({ type: 'turnEnded', turnId: `${threadId}:1`, status: { status: 'interrupted' }, durationMs: 1 });
    expect(buttons()).toEqual(['chat-send']);
  });

  it('moves nothing under the pointer when the first letter is written: what comes and goes stands before the rest', async () => {
    const row = () => [...q('chat-composer').closest('.chat-composer__row')!.querySelectorAll<HTMLElement>('button')].map((b) => b.dataset.testid);
    const behind = () => row().slice(row().indexOf('chat-context'));
    await push({ type: 'context', context: { used: 1000, window: 200_000 } });
    const isSame = async (last: string) => {
      const before = behind();
      await write('a');
      expect([before.slice(0, -1), before.at(-1), behind()]).toEqual([['chat-context', 'voice-talk', 'voice-dictate'], last, ['chat-context', 'voice-talk', 'voice-dictate', 'chat-send']]);
    };
    await isSame('chat-send');
    await write('');
    await work();
    await isSame('chat-stop');
    expect(row().slice(0, 2)).toEqual(['chat-add', 'chat-stop']);
    // What is dictated has one pill, between the ring and the button that sends.
    await act(async () => voice.setState({ dictation: threadId }));
    expect(row()).toEqual(['chat-add', 'chat-stop', 'chat-context', 'voice-language', 'voice-cancel', 'voice-insert', 'chat-send']);
    await act(async () => voice.setState({ dictation: null, talk: threadId }));
    expect([behind(), q('voice-talk').getAttribute('aria-pressed')]).toEqual([['chat-context', 'voice-talk', 'voice-dictate', 'chat-send'], 'true']);
    await act(async () => voice.setState({ talk: null }));
  });

  it('sends into the conversation while the agent works, or later when the user says so', async () => {
    const rows = ['Attach files', 'Ask about your screen', 'Use a skill', 'Side questionWait for the agent’s first answer.', 'New thread'];
    await write('x');
    expect(await plus()).toEqual(rows);
    await work();
    expect(await plus()).toEqual([...rows, 'Send when the agent is doneCtrl+Enter']);
    await write('');
    // Nothing is written that could wait.
    expect(await plus()).toEqual(rows);
    await write('a');
    await press(field(), 'Enter');
    await write('b');
    await press(field(), 'Enter', { ctrlKey: true });
    await write('c');
    await click(q('chat-add'));
    expect(await axeViolations(q('context-menu'))).toEqual([]);
    await click(q('chat-send-later'));
    expect([field().value, document.activeElement === field()]).toEqual(['', true]);
    expect(send.mock.calls).toEqual([[threadId, input('a'), 'steer'], [threadId, input('b'), 'queue'], [threadId, input('c'), 'queue']]);
  });

  it('does not stop the agent with the second click of two on the button that sends', async () => {
    await work();
    await write('a');
    await click(q('chat-send'));
    // The button that stops came under the pointer.
    expect(q('chat-send')).toBeNull();
    await click(q('chat-stop'));
    expect(interrupt).not.toHaveBeenCalled();
    ahead += 500;
    await click(q('chat-stop'));
    expect(interrupt).toHaveBeenCalledTimes(1);
  });

  it('sends with the key of the settings', async () => {
    const set = (sendKey?: string) => act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, agentMode: { ...s.settings.agentMode, sendKey } } })));
    await set('modEnter');
    try {
      await work();
      await write('a');
      expect(q('chat-send').title).toMatch(/ \(Ctrl\+Enter\)$/);
      expect((await plus()).at(-1)).toBe('Send when the agent is doneCtrl+Shift+Enter');
      const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      await act(async () => { field().dispatchEvent(enter); });
      // The browser writes the new line.
      expect([enter.defaultPrevented, send.mock.calls.length]).toEqual([false, 0]);
      await press(field(), 'Enter', { ctrlKey: true });
      expect(send).toHaveBeenLastCalledWith(threadId, input('a'), 'steer');
      // A waiting message that is being changed keeps to the same key.
      await queued('b');
      await click(q('chat-queue-edit-b'));
      const edit = q('chat-queue-item-b').querySelector('textarea')!;
      await typeInto(edit, 'c');
      await press(edit, 'Enter');
      expect(setQueue).not.toHaveBeenCalled();
      await press(edit, 'Enter', { ctrlKey: true });
      expect(setQueue.mock.calls[0][1][0].text).toBe('c');
    } finally {
      await set(undefined);
    }
  });

  it('says how to write to one of a group', async () => {
    await act(async () => listeners['chat:threads']({ upserts: [{ ...thread(threadId), channelId: 'ch' }], removed: [] }));
    Object.assign(window.mc.chat, { channels: { list: async () => [{ id: 'ch', name: 'Team', projectId: 'p', leadAgentRef: 'builtin:claude', memberAgentRefs: ['project:p:reviewer'], maxParallel: 1, maxAutoAssignmentsPerRequest: 1 }] } });
    await mounted.unmount();
    mounted = await mount(element({ threadId }));
    await vi.waitFor(() => expect(field().placeholder).toBe('Write to the group or @reviewer'));
  });

  it('writes to the member alone in the chat of a member of a group', async () => {
    await act(async () => listeners['chat:threads']({ upserts: [{ ...thread(threadId), channelId: 'ch' }], removed: [] }));
    const list = vi.fn(async () => [{ id: 'ch', name: 'Team', projectId: 'p', leadAgentRef: 'builtin:codex', memberAgentRefs: ['builtin:claude', 'project:p:reviewer'], maxParallel: 1, maxAutoAssignmentsPerRequest: 1 }]);
    Object.assign(window.mc.chat, { channels: { list } });
    await mounted.unmount();
    mounted = await mount(element({ threadId }));
    await act(async () => { await list.mock.results[0].value; });
    expect(field().placeholder).toBe('Write to Claude Code');
  });

  it('sends later with Cmd on macOS, where Ctrl+Enter sends at once', async () => {
    Object.assign(window.mc, { platform: 'darwin' });
    try {
      await work();
      await write('a');
      expect((await plus()).at(-1)).toContain('Cmd');
      for (const init of [{ metaKey: true }, { ctrlKey: true }]) {
        await write('a');
        await press(field(), 'Enter', init);
      }
      expect(send.mock.calls.map((c) => c[2])).toEqual(['queue', 'steer']);
    } finally {
      Object.assign(window.mc, { platform: 'win32' });
    }
  });

  it('says that the agent reads a message only once a request is answered, also one with questions', async () => {
    const said = () => q('chat-held').textContent;
    const ask = (more: object) => push({ type: 'approval', request: { requestId: 'r', kind: 'command', summary: 'ls', details: null, options: [], ...more } } as ThreadEvent);
    const done = () => push({ type: 'approvalDone', requestId: 'r', decision: { optionId: 'allow', kind: 'allowOnce', by: 'user' } });
    await work();
    await push({ type: 'userMessage', itemId: `${threadId}:1:0`, text: 'go', attachments: [] });
    await ask({});
    expect(said()).toBe('');
    await write('use the other one');
    expect(said()).toBe('The agent reads the message once you answer the request above.');
    // A low window cuts it to one line, so the whole of it is in the title too.
    expect(q('chat-held').title).toBe(said());
    await press(field(), 'Enter');
    expect(said()).toBe('');
    await push({ type: 'userMessage', itemId: `${threadId}:1:1`, text: 'use the other one', attachments: [] });
    expect(said()).toBe('The agent reads the message once you answer the request above.');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await done();
    expect(said()).toBe('');
    await ask({ requestId: 'r2', questions: [{ id: 'x', header: 'H', question: 'Which?', options: [], multiSelect: false }] });
    expect(said()).toBe('');
    await write('the first');
    expect(said()).toBe('The agent reads the message once you answer the request above.');
    await press(field(), 'Enter');
    await push({ type: 'userMessage', itemId: `${threadId}:1:2`, text: 'the first', attachments: [] });
    expect(said()).toBe('The agent reads the message once you answer the request above.');
    await push({ type: 'approvalDone', requestId: 'r2', decision: { optionId: 'x', kind: 'allowOnce', by: 'user' } });
    expect(said()).toBe('');
    // Words do answer a question that holds nobody.
    await push({ type: 'itemStarted', item: { id: 'open', turnId: `${threadId}:1`, startedAt: 1, endedAt: null, kind: 'question', questions: [{ id: 'x', text: 'Which?' }], state: 'open' } });
    await write('the second');
    expect(said()).toBe('');
  });

  it('still says that the turn stops after a look at another chat, and offers no way into that turn', async () => {
    const mine = threadId;
    const status = (id: string, status: string) => act(async () => listeners['chat:threads']({ upserts: [{ ...thread(id), status }], removed: [] }));
    const look = async (id: string) => { threadId = id; await mounted.rerender(element({ threadId })); };
    await status(mine, 'working');
    await work();
    await click(q('chat-stop'));
    await write('x');
    expect([stopSays(), (await plus()).length]).toEqual(['Stopping', 5]);
    await show(`c${++threads}`);
    const other = threadId;
    await look(other);
    expect(q('chat-stop')).toBeNull();
    await look(mine);
    expect(stopSays()).toBe('Stopping');
    // The next turn began while the other chat was shown: nobody stopped that one.
    await look(other);
    threadId = mine;
    await push({ type: 'turnEnded', turnId: `${mine}:1`, status: { status: 'interrupted' }, durationMs: 1 }, { type: 'turnStarted', turnId: `${mine}:2`, origin: 'queue' });
    await look(mine);
    expect([stopSays(), (await plus()).length]).toEqual(['', 6]);
  });

  /** The newest page is read on return: of a long turn, without the end of any. */
  const comeBack = async (mine: string, turnId: string) => {
    threadId = mine;
    const item = (n: number) => ({ id: `${turnId}:${n}`, turnId, startedAt: 1, endedAt: 2, kind: 'agentMessage', text: `t${n}` });
    const events = Array.from({ length: 200 }, (_, n) => ({ seq: 500 + n, at: 1, event: { type: 'itemCompleted', item: item(n + 1) } }));
    vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId: mine, events, cursor: 'x', hasOlder: true, wireSeq: seq } } as never);
    await act(async () => { await chatWire().setVisible(mine); });
    await mounted.rerender(element({ threadId }));
  };
  /** So many others that the model of the first one is dropped and read again. */
  const lookAway = async () => {
    for (let i = 0; i < 5; i++) {
      await show(`c${++threads}`);
      await mounted.rerender(element({ threadId }));
    }
  };
  const workingAs = (id: string) => act(async () => listeners['chat:threads']({ upserts: [{ ...thread(id), status: 'working' }], removed: [] }));
  const ended = (turnId: string): ThreadEvent => ({ type: 'turnEnded', turnId, status: { status: 'interrupted' }, durationMs: 1 });

  it('still says that a long turn stops when the page read on return has no end of a turn', async () => {
    const mine = threadId;
    await workingAs(mine);
    await push({ type: 'turnStarted', turnId: `${mine}:0`, origin: 'user' }, ended(`${mine}:0`));
    await work();
    await click(q('chat-stop'));
    await lookAway();
    await comeBack(mine, `${mine}:1`);
    expect(stopSays()).toBe('Stopping');
    await push(ended(`${mine}:1`));
    expect(q('chat-stop')).toBeNull();
  });

  it('lets the user stop the turn behind a stopped one, however long it is', async () => {
    const mine = threadId;
    await workingAs(mine);
    await work();
    await click(q('chat-stop'));
    await push(ended(`${mine}:1`), { type: 'turnStarted', turnId: `${mine}:2`, origin: 'queue' });
    expect(stopSays()).toBe('');
    await lookAway();
    await comeBack(mine, `${mine}:2`);
    expect([stopSays(), (q('chat-stop') as HTMLButtonElement).disabled]).toEqual(['', false]);
  });

  it('follows a stop of a start into the turn that just began, and not into the next start', async () => {
    await push({ type: 'starting', message: message('a') });
    await click(q('chat-stop'));
    const begun = (n: number): ThreadEvent => ({ type: 'turnStarted', turnId: `${threadId}:${n}`, origin: 'user' });
    await push(begun(1), { type: 'starting', message: null });
    expect(stopSays()).toBe('Stopping');
    await push(ended(`${threadId}:1`), { type: 'starting', message: message('b') });
    expect(stopSays()).toBe('');
    await click(q('chat-stop'));
    await push({ type: 'starting', message: null }, { type: 'starting', message: message('c') });
    expect(stopSays()).toBe('');
  });

  it('does not take the next start for one that is stopping when the stop ended while another chat was shown', async () => {
    const mine = threadId;
    const status = (status: string) => act(async () => listeners['chat:threads']({ upserts: [{ ...thread(mine), status }], removed: [] }));
    await status('starting');
    await click(q('chat-stop'));
    expect(stopSays()).toBe('Stopping');
    await show(`c${++threads}`);
    await mounted.rerender(element({ threadId }));
    await status('stopped');
    await status('starting');
    threadId = mine;
    await mounted.rerender(element({ threadId }));
    expect(stopSays()).toBe('');
  });

  it('can be stopped from the send on, before the agent works', async () => {
    await push({ type: 'starting', message: message('a') });
    expect(q('chat-stop')).not.toBeNull();
    expect(queueRows()).toEqual([]);
    await click(q('chat-stop'));
    expect(interrupt).toHaveBeenCalledWith(threadId);
    await push({ type: 'queueChanged', items: [message('a')] }, { type: 'starting', message: null });
    expect(q('chat-stop')).toBeNull();
    // A start without a message, as when the queue goes on after a restart.
    for (const [status, stops] of [['resuming', true], ['starting', true], ['idle', false]]) {
      await act(async () => listeners['chat:threads']({ upserts: [{ ...thread(threadId), status }], removed: [] }));
      expect(q('chat-stop') !== null).toBe(stops);
    }
  });

  it('says when a message goes out that the agent cannot take while it works', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const title = () => q('chat-queue').getAttribute('aria-label');
      await work(false);
      await write('x');
      expect([(await plus()).length, q('chat-send').title]).toEqual([5, 'Send message (Enter)']);
      await queued('a');
      expect([title(), q('chat-queue-send-a')]).toEqual(['Goes out when the agent is done', null]);
      await queued('a', 'b');
      expect(title()).toBe('Go out one by one when the agent is done (2)');
      // The next turn begins in a moment: nobody has to do anything.
      await push({ type: 'turnEnded', turnId: `${threadId}:1`, status: { status: 'completed' }, durationMs: 1 });
      expect(title()).toBe('Go out one by one when the agent is done (2)');
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(title()).toBe('Waiting to be sent (2)');
      await push({ type: 'starting', message: message('a') }, { type: 'queueChanged', items: [message('b')] });
      expect(title()).toBe('Goes out when the agent is ready');
      await queued('b', 'c');
      expect(title()).toBe('Go out when the agent is ready (2)');
    } finally {
      vi.useRealTimers();
    }
  });

  it('attaches dropped images and names other files in the text', async () => {
    await write('look at');
    await drop([file('ok.png')]);
    media.addPath.mockResolvedValueOnce({ ok: false, code: 'refused' });
    await drop([file('ok.png'), file('fake.png'), file('a.ts'), file('gone.ts')]);
    // What is no picture inside goes as a path, like every other file.
    expect(field().value).toBe('look at @C:/p/fake.png @C:/p/a.ts ');
    expect(field().selectionStart).toBe(field().value.length);
    expect(toastRows().at(-1).text).toBe('Skipped items that could not be added: 1');
    await press(field(), 'Enter');
    expect(send).toHaveBeenCalledWith(threadId, input('look at @C:/p/fake.png @C:/p/a.ts', [picture('C:\\p\\ok.png')]), 'steer');
  });

  it('takes several files at once', async () => {
    chosen.push('C:\\p\\a.ts', 'C:\\p\\b.ts');
    await click(q('chat-add'));
    await click(q('chat-add-file'));
    chosen.length = 1;
    expect(field().value).toBe('@C:/p/a.ts @C:/p/b.ts ');
    expect(q('chat-attach-0').querySelector('img')).not.toBeNull();
  });

  it('ends the dictation with the button, Enter and Escape, also while nothing is written', async () => {
    dictation.finishDictation.mockClear();
    await work();
    await act(async () => voice.setState({ dictation: threadId }));
    // The agent works and the field is empty: the button sends what is said and does not stop the agent.
    await click(q('chat-send'));
    await press(field(), 'Enter', { shiftKey: true });
    await press(field(), 'Enter');
    expect(dictation.finishDictation.mock.calls).toEqual([[threadId, 'send'], [threadId, 'send']]);
    await write('x');
    // A message that waits for the agent is no way to end it.
    expect((await plus()).some((row) => row?.startsWith('Send when'))).toBe(false);
    await press(field(), 'Escape');
    expect(dictation.cancelDictation.mock.calls).toEqual([[threadId]]);
    await act(async () => voice.setState({ dictation: null }));
    await press(field(), 'Escape');
    expect([dictation.cancelDictation.mock.calls.length, send.mock.calls, interrupt.mock.calls]).toEqual([1, [], []]);
  });

  it('puts what was said behind a word, and of another chat into the field of that one', async () => {
    await write('look');
    await act(async () => speech.insertInto(threadId, 'at this', null));
    expect(field().value).toBe('look at this');
    field().setSelectionRange(0, 0);
    await act(async () => speech.insertInto(threadId, 'please', null));
    expect(field().value).toBe('please look at this');
    await write('look at this');
    await act(async () => speech.insertInto('elsewhere', 'at that', null));
    expect([field().value, contentOf('elsewhere').text]).toEqual(['look at this', 'at that']);
  });

  it('sends what was said, and leaves what is written; a refused one is in the field', async () => {
    await write('mine');
    let isSent;
    await act(async () => { isSent = await speech.sendFromVoice(threadId, 'said'); });
    expect([isSent, field().value, send.mock.calls]).toEqual([true, 'mine', [[threadId, input('said'), 'steer']]]);
    send.mockResolvedValueOnce({ ok: false, code: 'busy', message: 'x' });
    await act(async () => { isSent = await speech.sendFromVoice(threadId, 'again'); });
    expect([isSent, field().value.includes('again'), field().value.includes('mine')]).toEqual([false, true, true]);
  });

  it('sends an image alone and lets it be removed', async () => {
    await click(q('chat-add'));
    await click(q('chat-add-file'));
    expect(media.addPath).toHaveBeenCalledWith({ draft: expect.any(String) }, 'C:\\p\\chosen.png');
    const [owner] = media.addPath.mock.calls[0];
    expect(q('chat-attach-0').querySelector('img')).not.toBeNull();
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('chat-attach-0-remove'));
    expect(q('chat-attach-0')).toBeNull();
    expect(media.remove.mock.calls).toEqual([[owner, 'm' + pictures]]);
    await drop([file('ok.png')]);
    await press(field(), 'Enter');
    expect(send).toHaveBeenCalledWith(threadId, input('', [picture('C:\\p\\ok.png')]), 'steer');
  });
});

describe('a pasted picture', () => {
  const paste = async (files: File[], text = '') => {
    const e = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(e, { clipboardData: { files, getData: () => text } });
    await act(async () => { field().dispatchEvent(e); });
    return e.defaultPrevented;
  };
  const shot = () => new File([new Uint8Array([1, 2])], 'image.png', { type: 'image/png' });

  it('goes with the message as a picture that has a name, and can be looked at', async () => {
    await write('see');
    expect(await paste([shot()])).toBe(true);
    const [owner, bytes, name] = media.add.mock.calls[0];
    expect([[...bytes], name]).toEqual([[1, 2], expect.stringMatching(/^Picture \d\d\.\d\d\.\d\d\.png$/)]);
    await click(q('chat-attach-0').querySelector('button')!);
    expect(document.querySelector('[data-testid="chat-viewer"] img')).not.toBeNull();
    await click(q('chat-viewer-close'));
    await press(field(), 'Enter');
    expect(send).toHaveBeenCalledWith(threadId, input('see', [picture(name, owner)]), 'steer');
    expect(field().value).toBe('');
    expect(q('chat-attach-0')).toBeNull();
    // Its draft goes when the service has the message, not before.
    expect(media.remove).not.toHaveBeenCalled();
  });

  it('stands where it was pasted or dropped, however long the copy of each one takes', async () => {
    const answers: Record<string, () => void> = {};
    const late = (name: string) => new Promise((resolve) => { answers[name] = () => resolve(kept(name)); });
    media.add.mockImplementation((_owner, _bytes, name) => late(name));
    media.addPath.mockImplementation((_owner, path) => late(path.split('\\').pop()));
    const named = (name: string) => new File([new Uint8Array([1])], name, { type: 'image/png' });
    const answer = async (...names: string[]) => { for (const name of names) await act(async () => answers[name]()); };
    const names = () => [...document.querySelectorAll('[data-testid^="chat-attach-"] [data-testid^="chat-media-"]')].map((el) => el.getAttribute('aria-label'));
    await paste(['big.png', 'one.png', 'two.png'].map(named));
    await drop(['drop1.png', 'drop2.png'].map((name) => file(name)));
    await vi.waitFor(() => expect(Object.keys(answers)).toHaveLength(5));
    await answer('two.png', 'drop2.png', 'one.png', 'drop1.png');
    expect(names()).toEqual(['one.png', 'two.png', 'drop1.png', 'drop2.png']);
    await write('see');
    await press(field(), 'Enter');
    await answer('big.png');
    expect(send.mock.calls[0][1].attachments.map((a: any) => a.media.name)).toEqual(['big.png', 'one.png', 'two.png', 'drop1.png', 'drop2.png']);
  });

  it('leaves a copied text to the field, also one that comes with a picture', async () => {
    expect(await paste([])).toBe(false);
    expect(await paste([shot()], 'cells of a table')).toBe(false);
    expect(media.add).not.toHaveBeenCalled();
    // The name of a copied file is no text, and only pictures are read here.
    const e = [Object.defineProperty(shot(), 'name', { value: 'cat.png' }), file('a.ts')];
    expect(await paste(e, 'cat.png')).toBe(true);
    expect(media.add.mock.calls.map((c) => c[2])).toEqual(['cat.png']);
    await vi.waitFor(() => expect(field().value).toBe('@C:/p/a.ts '));
  });

  it('is waited for, and a message whose picture failed does not go without it', async () => {
    let answer = (_: unknown) => {};
    const late = () => media.add.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    late();
    await write('see');
    await paste([shot()]);
    expect(q('chat-attach-adding')).not.toBeNull();
    expect(await axeViolations(mounted.container)).toEqual([]);
    await press(field(), 'Enter');
    expect(send).not.toHaveBeenCalled();
    await act(async () => answer(kept('a.png')));
    expect(send.mock.calls).toEqual([[threadId, input('see', [picture('a.png')]), 'steer']]);
    late();
    await write('again');
    await paste([shot()]);
    await press(field(), 'Enter');
    await act(async () => answer({ ok: false, code: 'refused', key: 'Ten obraz jest większy niż 20 MB.' }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(field().value).toBe('again');
    expect(toastRows().at(-1).text).toBe('This picture is larger than 20 MB.');
  });

  it('goes with a message that is sent in the same moment, and nobody writes on until then', async () => {
    let answer = (_: unknown) => {};
    media.add.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await write('see');
    const pasted = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { files: [shot()], getData: () => '' } });
    await act(async () => {
      field().dispatchEvent(pasted);
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(send).not.toHaveBeenCalled();
    expect(field().readOnly).toBe(true);
    await act(async () => answer(kept('a.png')));
    expect(send.mock.calls).toEqual([[threadId, input('see', [picture('a.png')]), 'steer']]);
    expect([field().value, field().readOnly, q('chat-attach-0')]).toEqual(['', false, null]);
  });

  it('goes with its message when the user is in another thread by then', async () => {
    const answers: Array<(_: unknown) => void> = [];
    media.add.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    const first = threadId;
    await write('see');
    await paste([shot()]);
    await press(field(), 'Enter');
    await show(`c${++threads}`);
    await mounted.rerender(element({ threadId }));
    await write('here');
    await act(async () => answers.shift()!(kept('a.png')));
    expect(send.mock.calls).toEqual([[first, input('see', [picture('a.png')]), 'steer']]);
    expect(field().value).toBe('here');
    // Back again before the picture is there: it is still on its way, and goes once.
    await mounted.rerender(element({ threadId: first }));
    expect(field().value).toBe('');
    await write('more');
    await paste([shot()]);
    await press(field(), 'Enter');
    await mounted.rerender(element({ threadId }));
    await mounted.rerender(element({ threadId: first }));
    expect([field().value, field().readOnly]).toEqual(['more', true]);
    await act(async () => answers.shift()!(kept('b.png')));
    expect(send.mock.calls.slice(1)).toEqual([[first, input('more', [picture('b.png')]), 'steer']]);
    expect([field().value, field().readOnly]).toEqual(['', false]);
    // One that failed holds the message back there too.
    await write('last');
    await paste([shot()]);
    await press(field(), 'Enter');
    await mounted.rerender(element({ threadId }));
    await act(async () => answers.shift()!({ ok: false, code: 'refused', key: 'Ten obraz jest większy niż 20 MB.' }));
    await mounted.rerender(element({ threadId: first }));
    expect(send).toHaveBeenCalledTimes(2);
    expect([field().value, field().readOnly]).toEqual(['last', false]);
  });

  it('stays in the composer with its message when the thread is archived before it is there', async () => {
    let answer = (_: unknown) => {};
    media.add.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await write('see');
    await paste([shot()]);
    await press(field(), 'Enter');
    expect(field().readOnly).toBe(true);
    await act(() => archiveThread(threadId, true));
    expect(archive.mock.calls).toEqual([[threadId, true]]);
    await mounted.rerender(element({}));
    await act(async () => answer(kept('a.png')));
    expect(send).not.toHaveBeenCalled();
    await mounted.rerender(element({ threadId }));
    expect([field().value, field().readOnly, q('chat-attach-0') !== null]).toEqual(['see', false, true]);
  });

  it('is waited for while the path of a dropped file is asked for; a file without one holds the message back', async () => {
    let answer = (_: string[]) => {};
    const paths = vi.spyOn(window.mc, 'pathsForFiles').mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await write('see');
    await drop([file('ok.png'), file('a.ts')]);
    await press(field(), 'Enter');
    expect(send).not.toHaveBeenCalled();
    await act(async () => answer(['C:\\p\\ok.png', 'C:\\p\\a.ts']));
    await vi.waitFor(() => expect(send.mock.calls).toEqual([[threadId, input('see @C:/p/a.ts', [picture('C:\\p\\ok.png')]), 'steer']]));
    await write('again');
    paths.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await drop([file('ok.png')]);
    await press(field(), 'Enter');
    await act(async () => answer(['']));
    expect(send).toHaveBeenCalledTimes(1);
    expect([field().value, field().readOnly]).toEqual(['again', false]);
    await press(field(), 'Enter');
    expect(send).toHaveBeenCalledTimes(2);
    // The paths of a paste are asked for as such.
    paths.mockReset().mockResolvedValue(['C:\\p\\a.ts']);
    await paste([file('a.ts')]);
    expect(paths).toHaveBeenCalledWith([expect.any(File)], true);
    paths.mockRestore();
  });

  it('goes to the members of a channel also when the lead sees none', async () => {
    await act(async () => listeners['chat:threads']({ upserts: [{ ...thread(threadId), channelId: 'c' }], removed: [] }));
    await push({ type: 'sessionReady', providerSessionId: 's', model: null, cwd: 'C:\\wt', capabilities: { ...caps, images: false } });
    await write('look');
    await paste([shot()]);
    expect(q('chat-unseen')).not.toBeNull();
    await write('@codex look');
    expect(q('chat-unseen')).toBeNull();
    await press(field(), 'Enter');
    expect(send.mock.calls).toEqual([[threadId, input('@codex look', [expect.objectContaining({ kind: 'image' })]), 'steer']]);
  });

  it('is held back in the chat of a member of a group, whose mentions go to nobody else', async () => {
    await act(async () => listeners['chat:threads']({ upserts: [{ ...thread(threadId), channelId: 'c' }], removed: [] }));
    const list = vi.fn(async () => [{ id: 'c', name: 'Team', projectId: 'p', leadAgentRef: 'builtin:codex', memberAgentRefs: ['builtin:claude'], maxParallel: 1, maxAutoAssignmentsPerRequest: 1 }]);
    Object.assign(window.mc.chat, { channels: { list } });
    await mounted.unmount();
    mounted = await mount(element({ threadId }));
    await act(async () => { await list.mock.results[0].value; });
    await push({ type: 'sessionReady', providerSessionId: 's', model: null, cwd: 'C:\\wt', capabilities: { ...caps, images: false } });
    await write('@codex look');
    await paste([shot()]);
    expect(q('chat-unseen')).not.toBeNull();
  });

  it('comes back with a message that was refused', async () => {
    send.mockResolvedValueOnce({ ok: false, code: 'capReached' });
    await write('see');
    await paste([shot()]);
    await press(field(), 'Enter');
    expect(field().value).toBe('see');
    expect(q('chat-attach-0')).not.toBeNull();
    await press(field(), 'Enter');
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it('is held back from an agent that sees none, with a way out', async () => {
    const blind = (images?: boolean) => push({ type: 'sessionReady', providerSessionId: 's', model: null, cwd: 'C:\\wt', capabilities: { ...caps, images } });
    await write('see');
    await paste([shot()]);
    expect(q('chat-unseen')).toBeNull();
    await blind(false);
    expect(q('chat-unseen').textContent).toContain('cannot see pictures');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await press(field(), 'Enter');
    expect(send).not.toHaveBeenCalled();
    const [owner] = media.add.mock.calls[0];
    await click(q('chat-unseen-save'));
    expect(media.saveToProject).toHaveBeenCalledWith(owner, `m${pictures}`, { thread: threadId });
    expect(field().value).toBe(`see @m${pictures}.png `);
    await press(field(), 'Enter');
    expect(send).toHaveBeenCalledWith(threadId, input(`see @m${pictures}.png`), 'steer');

    await paste([shot()]);
    await click(q('chat-unseen-remove'));
    expect(q('chat-attach-0')).toBeNull();
    // A file is named, as always.
    await drop([file('ok.png')]);
    expect(field().value).toBe('@C:/p/ok.png ');
  });

  // The service says which pictures the agent cannot use: one that lost its file too, none of a message to members.
  it('waits in the queue of an agent that sees none until the user decides', async () => {
    const { media: shotMedia } = kept('a.png', { sourcePath: 'C:\\tmp\\a.png' });
    const waits = { ...message('a'), attachments: [{ kind: 'image' as const, path: 'a.png', mime: null, media: shotMedia as any }], unseen: [shotMedia.id] };
    await push(
      { type: 'sessionReady', providerSessionId: 's', model: null, cwd: 'C:\\wt', capabilities: { ...caps, images: false } },
      { type: 'queueChanged', items: [{ ...waits, unseen: undefined }] },
    );
    expect([q('chat-unseen'), q('chat-queue-send-a') !== null]).toEqual([null, true]);
    await push({ type: 'queueChanged', items: [waits] });
    expect(queueRows()).toEqual(['A \u00b7 a.png']);
    expect(q('chat-queue-send-a')).toBeNull();
    await click(q('chat-unseen-save'));
    expect(setQueue).toHaveBeenLastCalledWith(threadId, [{ ...waits, text: `A @m${pictures}.png`, attachments: [] }]);
    await push({ type: 'queueChanged', items: [{ ...waits, text: '' }] });
    await click(q('chat-unseen-remove'));
    expect(setQueue).toHaveBeenLastCalledWith(threadId, []);
  });

  it('is taken out of the queue as it is when the picture was saved', async () => {
    const { media: shotMedia } = kept('a.png');
    const waits = { ...message('a'), attachments: [{ kind: 'image' as const, path: 'a.png', mime: null, media: shotMedia as any }], unseen: [shotMedia.id] };
    await push({ type: 'queueChanged', items: [waits] });
    let answer = (_: unknown) => {};
    media.saveToProject.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await click(q('chat-unseen-save'));
    await push({ type: 'queueChanged', items: [{ ...waits, text: 'edited', attachments: waits.attachments.map((a) => ({ ...a })) }, message('b')] });
    await act(async () => answer({ ok: true, path: 'C:\\wt\\a.png' }));
    expect(setQueue.mock.calls).toEqual([[threadId, [{ ...waits, text: 'edited @a.png', attachments: [] }, message('b')]]]);
  });
});

describe('prompts behind "/"', () => {
  const slash = async (rest = '') => { await act(async () => field().focus()); await press(field(), '/'); await typeInto(field(), `/${rest}`); };
  const shown = () => [...document.querySelectorAll('[data-testid^="chat-prompt-"]')].map((el) => el.textContent);

  it('lists the prompts of the project and fills the picked one with the place of the thread', async () => {
    await slash();
    expect(shown()).toEqual(['Review', 'Tests']);
    await typeInto(field(), '/REV');
    expect(shown()).toEqual(['Review']);
    await press(field(), 'Enter');
    await vi.waitFor(() => expect(field().value).toBe('review feature in C:\\wt (P)'));
    expect(branches).toHaveBeenCalledWith('p', { worktree: 'C:\\wt' });
    expect(send).not.toHaveBeenCalled();
    expect(shown()).toEqual([]);
  });

  it('are also in the menu of the plus, and go where the caret is', async () => {
    await write('first  then this');
    field().setSelectionRange(6, 6);
    await click(q('chat-add'));
    await click(q('chat-add-prompt'));
    expect([shown(), document.activeElement]).toEqual([['Review', 'Tests'], q('chat-prompt-s1')]);
    expect(await axeViolations(q('chat-prompts'))).toEqual([]);
    // Here a letter finds a row.
    await press(q('chat-prompt-s1'), 't');
    expect(document.activeElement).toBe(q('chat-prompt-s2'));
    await click(q('chat-prompt-s2'));
    expect([field().value, shown()]).toEqual(['first run the tests then this', []]);
    await click(q('chat-add'));
    await click(q('chat-add-prompt'));
    await press(q('chat-prompt-s1'), 'Escape');
    expect([shown(), document.activeElement]).toEqual([[], field()]);
  });

  it('stay over the composer when the window changes its size', async () => {
    const box = vi.spyOn(q('chat-composer').closest<HTMLElement>('.chat-composer')!, 'getBoundingClientRect');
    const at = (left: number) => box.mockReturnValue(new DOMRect(left, 500, 400, 48));
    at(300);
    await slash();
    const left = () => document.querySelector<HTMLElement>('.chat-slash')!.style.left;
    expect(left()).toBe('300px');
    at(120);
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    expect(left()).toBe('120px');
  });

  it('do not come up from the menu of the plus once the user writes or sends', async () => {
    let read = (_: unknown) => {};
    skills.mockReturnValue(new Promise((resolve) => { read = resolve; }));
    const { snippets } = store.getS();
    await act(async () => store.update((s: any) => ({ ...s, snippets: [] })));
    await click(q('chat-add'));
    await click(q('chat-add-prompt'));
    await write('hello wor');
    await act(async () => read([{ skillRef: 'user:zed', name: 'zed', description: '', projectId: null, enabled: true, readBy: ['claude'] }]));
    expect([q('chat-prompts'), document.activeElement]).toEqual([null, field()]);
    await act(async () => store.update((s: any) => ({ ...s, snippets })));
  });

  it('say so when there are none', async () => {
    const { snippets } = store.getS();
    await act(async () => store.update((s: any) => ({ ...s, snippets: [] })));
    await click(q('chat-add'));
    await click(q('chat-add-prompt'));
    await vi.waitFor(() => expect(q('chat-prompts')?.textContent).toBe('You have no skills or prompts yet'));
    await act(async () => store.update((s: any) => ({ ...s, snippets })));
  });

  it('lets a command of the agent through', async () => {
    await slash('init');
    expect(shown()).toEqual([]);
    await press(field(), 'Enter');
    expect(send).toHaveBeenCalledWith(threadId, input('/init'), 'steer');
  });

  it('runs a command of unimux itself, unless something else is in the message', async () => {
    await slash('compact');
    await press(field(), 'Enter');
    expect([compact.mock.calls, field().value]).toEqual([[[threadId]], '']);
    expect(send).not.toHaveBeenCalled();
    // Nothing was answered yet, so there is nothing to ask about: the question stays.
    await write('/btw why?');
    await press(field(), 'Enter');
    expect([field().value, toastRows().at(-1).text]).toEqual(['/btw why?', 'Wait for the agent’s first answer.']);
    await write('/compact');
    await drop([file('ok.png')]);
    await press(field(), 'Enter');
    expect(send).toHaveBeenCalledWith(threadId, input('/compact', [picture('C:\\p\\ok.png')]), 'steer');
  });

  it('offers the skills the agent reads and names the picked one in the text', async () => {
    const skill = (name: string, more: object = {}) => ({ skillRef: `user:${name}`, name, description: '', projectId: null, enabled: true, readBy: ['claude'], ...more });
    skills.mockResolvedValue([
      skill('tidy-tests'), skill('off', { enabled: false }), skill('for-codex', { readBy: ['codex'] }),
      skill('deploy'), skill('deploy', { skillRef: 'project:p:deploy', projectId: 'p' }),
    ]);
    const offered = () => [...document.querySelectorAll('[data-testid^="chat-skill-"]')].map((el) => el.getAttribute('data-testid'));
    await slash();
    expect(skills).toHaveBeenCalledWith('p');
    expect(offered()).toEqual(['chat-skill-project:p:deploy', 'chat-skill-user:tidy-tests']);
    expect(await axeViolations(q('chat-prompts'))).toEqual([]);
    await typeInto(field(), '/tidy');
    expect([shown(), offered()]).toEqual([[], ['chat-skill-user:tidy-tests']]);
    await press(field(), 'Enter');
    expect(field().value).toBe('Use the skill “tidy-tests”: ');
    expect(send).not.toHaveBeenCalled();
  });

  it('finds a ready skill by the name the user knows, and gives the agent the name of its folder', async () => {
    const { description } = (await import(/* @vite-ignore */ `${src}starterGallery/content/skills`)).starterSkill('bug-report');
    const skill = { skillRef: 'user:bug-report', name: 'bug-report', scope: 'user', path: '', description, projectId: null, enabled: true, readBy: ['claude'] };
    skills.mockResolvedValue([skill]);
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'pl' } })));
    await slash('zgłoszenie');
    expect(q('chat-skill-user:bug-report').textContent).toBe('Zgłoszenie błędu');
    await press(field(), 'Enter');
    expect(field().value).toBe('Użyj umiejętności „bug-report”: ');
    await act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } })));
  });

  it('leaves a command of the agent alone that is only a part of the name of a skill', async () => {
    const skill = (name: string) => ({ skillRef: `user:${name}`, name, description: '', projectId: null, enabled: true, readBy: ['claude'] });
    skills.mockResolvedValue([skill('a-check'), skill('strategic-compact'), skill('check-api')]);
    await slash('compact');
    expect(q('chat-skill-user:strategic-compact')).not.toBeNull();
    await press(field(), 'Enter');
    expect([compact.mock.calls, send.mock.calls]).toEqual([[[threadId]], []]);
    // What begins with the text goes first, and Enter picks it.
    await slash('check');
    expect([...document.querySelectorAll('[data-testid^="chat-skill-"]')].map((el) => el.textContent)).toEqual(['check-api', 'a-check']);
    await press(field(), 'Enter');
    expect(field().value).toBe('Use the skill “check-api”: ');
  });

  it('takes the arrows, and gives letters and Esc back to the field', async () => {
    await slash();
    await press(field(), 'ArrowUp');
    expect(document.activeElement).toBe(q('chat-prompt-s2'));
    await press(q('chat-prompt-s2'), 't');
    expect(document.activeElement).toBe(field());
    expect(shown()).toHaveLength(2);
    await press(field(), 'ArrowDown');
    await press(q('chat-prompt-s1'), 'Escape');
    expect(shown()).toEqual([]);
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('/');
    await slash();
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(shown()).toEqual([]);
  });
});

describe('the stop button', () => {
  it('says that the agent is stopping until the turn ends, also when another one follows at once', async () => {
    await work();
    expect(stopSays()).toBe('');
    await click(q('chat-stop'));
    expect([stopSays(), (q('chat-stop') as HTMLButtonElement).disabled]).toEqual(['Stopping', true]);
    expect(document.activeElement).toBe(field());
    expect(await axeViolations(mounted.container)).toEqual([]);
    await push(
      { type: 'turnEnded', turnId: `${threadId}:1`, status: { status: 'interrupted' }, durationMs: 1 },
      { type: 'turnStarted', turnId: `${threadId}:2`, origin: 'routine' },
    );
    expect([stopSays(), (q('chat-stop') as HTMLButtonElement).disabled]).toEqual(['', false]);
    interrupt.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'gone' });
    await click(q('chat-stop'));
    expect((q('chat-stop') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('the stop and the live line', () => {
  it('the line says that the agent is stopping instead of its step, and forgets it with the turn', async () => {
    const { LiveLine } = await import(/* @vite-ignore */ `${src}agent/LiveLine`);
    const line = await mount(React.createElement(LiveLine, { threadId }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const passed = () => act(async () => { vi.advanceTimersByTime(3000); });
      const text = () => q('chat-live-text')?.textContent;
      await work();
      await passed();
      expect(text()).toBe('Thinking');
      await click(q('chat-stop'));
      await passed();
      expect(text()).toBe('Stopping');
      // A screen reader heard it from the composer already, and does not find what is over.
      expect(line.container.querySelector('[role="status"]')!.textContent).toBe('');
      await push(
        { type: 'turnEnded', turnId: `${threadId}:1`, status: { status: 'interrupted' }, durationMs: 1 },
        { type: 'turnStarted', turnId: `${threadId}:2`, origin: 'routine' },
      );
      await passed();
      expect(text()).toBe('Thinking');
    } finally {
      vi.useRealTimers();
      await line.unmount();
    }
  });
});

describe('queue', () => {
  it('does a message in a new thread, and keeps it when that cannot start', async () => {
    const start = vi.fn(async (request: any): Promise<any> => ({ ok: false, code: 'spawnFailed', request }));
    (window as any).mc.chat.start = start;
    await queued('a', 'b');
    const inThread = async (id: string) => {
      await act(async () => { q(`chat-queue-item-${id}`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
      await click(q(`chat-queue-thread-${id}`));
    };
    await inThread('a');
    expect(queueRows()).toEqual(['A', 'B']);
    // It does not go out here while it starts there.
    expect(holdQueued.mock.calls).toEqual([[threadId, 'a'], [threadId, null]]);
    start.mockImplementation(async (request) => ({ ok: true, thread: { ...threadIndex.getThread(threadId), id: request.threadId } }));
    await inThread('a');
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ agentRef: 'builtin:claude', projectId: 'p', initialMessage: { text: 'A', attachments: [] }, place: 'thread', whenFull: 'wait' }));
    expect(queueRows()).toEqual(['B']);
    expect(setQueue).toHaveBeenLastCalledWith(threadId, [message('b')]);
  });

  it('moves, removes and edits messages', async () => {
    expect(q('chat-queue')).toBeNull();
    await queued('a', 'b', 'c');
    expect(q('chat-queue').textContent).toContain('Waiting to be sent (3)');
    expect(q('chat-queue-send-a')).not.toBeNull(); // nothing runs: it starts the next turn
    expect(await axeViolations(mounted.container)).toEqual([]);
    const row = q('chat-queue-edit-a');
    expect(document.getElementById(row.getAttribute('aria-describedby')!)!.textContent).toBe('Edit');
    // A row is its text; what else can be done with it comes with the pointer or the focus.
    expect([...q('chat-queue-item-a').querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['A', 'Send now', 'Delete']);
    const menu = () => act(async () => { q('chat-queue-item-c').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await menu();
    expect(await axeViolations(q('context-menu'))).toEqual([]);
    await click(q('chat-queue-up-c'));
    q('chat-queue-edit-c').focus();
    await press(q('chat-queue-edit-c'), 'ArrowUp', { altKey: true }); // before the service reports the first move
    expect(document.activeElement).toBe(q('chat-queue-edit-c'));
    expect(queueRows()).toEqual(['C', 'A', 'B']);
    expect(setQueue).toHaveBeenLastCalledWith(threadId, ['c', 'a', 'b'].map(message));
    await queued('c', 'a', 'b');
    await click(q('chat-queue-remove-a'));
    await queued('c', 'b');
    const setCaret = vi.spyOn(HTMLTextAreaElement.prototype, 'setSelectionRange');
    await click(q('chat-queue-edit-b'));
    const edit = q('chat-queue-item-b').querySelector('textarea')!;
    // The text is continued at its end, and the caret stays where the user puts it then.
    expect([setCaret.mock.contexts, setCaret.mock.calls]).toEqual([[edit], [[1, 1]]]);
    await typeInto(edit, 'better');
    expect(setCaret).toHaveBeenCalledTimes(1);
    setCaret.mockRestore();
    await press(edit, 'Enter');
    expect(setQueue).toHaveBeenLastCalledWith(threadId, [message('c'), { ...message('b'), text: 'better' }]);
    expect(queueRows()).toEqual(['C', 'better']);
  });

  it('puts a message where it is dropped', async () => {
    await queued('a', 'b', 'c');
    const drag = (type: string, id: string) => act(async () => {
      q(`chat-queue-item-${id}`).dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { types: [], setData: () => undefined } }));
    });
    await drag('dragstart', 'a');
    await drag('dragover', 'c');
    await drag('drop', 'c');
    expect(queueRows()).toEqual(['B', 'C', 'A']);
    expect(setQueue).toHaveBeenLastCalledWith(threadId, ['b', 'c', 'a'].map(message));
  });

  // The service takes the message out itself (service_tests.rs): once, with its origin, and in the order of the queue.
  it('sends one now: the service takes it out of the queue, and it stays when it did not go out', async () => {
    await work();
    await queued('a', 'b');
    await click(q('chat-queue-send-b'));
    expect(sendQueued.mock.calls).toEqual([[threadId, 'b']]);
    await queued('a');
    expect(queueRows()).toEqual(['A']);
    sendQueued.mockResolvedValueOnce({ ok: false, code: 'notInstalled', message: 'gone' });
    await click(q('chat-queue-send-a'));
    expect(q('chat-failure')).not.toBeNull();
    expect(queueRows()).toEqual(['A']);
    await click(q('chat-queue-send-a'));
    expect(q('chat-failure')).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(setQueue).not.toHaveBeenCalled();
  });

  it('sends one now from the queue that a failed start left', async () => {
    // No session was ever ready, so nothing is known about the provider.
    await queued('a', 'b', 'c');
    await click(q('chat-queue-send-b'));
    expect(sendQueued.mock.calls).toEqual([[threadId, 'b']]);
    expect(send).not.toHaveBeenCalled();
    expect(setQueue).not.toHaveBeenCalled();
  });

  it('shows the queue as it is when a change is refused', async () => {
    await queued('a', 'b');
    setQueue.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'gone' });
    await click(q('chat-queue-remove-a'));
    expect(queueRows()).toEqual(['A', 'B']);
    expect(toastRows().at(-1).text).toBe('The queue could not be changed: gone');
  });

  it('keeps a message back while it is open, and lets it go only with its new text', async () => {
    const order: string[] = [];
    holdQueued.mockImplementation(async (_: string, id: string | null) => { order.push(`hold ${id}`); return { ok: true }; });
    let saved = () => {};
    setQueue.mockImplementationOnce(() => new Promise((resolve) => { saved = () => { order.push('saved'); resolve({ ok: true }); }; }));
    await work();
    await queued('a', 'b');
    await click(q('chat-queue-edit-a'));
    expect(order).toEqual(['hold a']);
    const edit = q('chat-queue-item-a').querySelector('textarea')!;
    await typeInto(edit, 'better');
    await press(edit, 'Enter');
    expect(order).toEqual(['hold a']);
    await act(async () => saved());
    expect(order).toEqual(['hold a', 'saved', 'hold null']);
    await click(q('chat-queue-edit-b'));
    await press(q('chat-queue-item-b').querySelector('textarea')!, 'Escape');
    expect(order.slice(3)).toEqual(['hold b', 'hold null']);
    // The user goes to another chat.
    await click(q('chat-queue-edit-b'));
    await mounted.unmount();
    expect(order.slice(5)).toEqual(['hold b', 'hold null']);
    mounted = await mount(element({ threadId }));
  });

  it('keeps the new text of an edit, and its message back, while the user looks at another chat', async () => {
    const mine = threadId;
    await work();
    await queued('a');
    await click(q('chat-queue-edit-a'));
    await typeInto(q('chat-queue-item-a').querySelector('textarea')!, 'better');
    // So many others that the model of the first one is dropped and read again.
    for (let i = 0; i < 5; i++) {
      await show(`c${++threads}`);
      await mounted.rerender(element({ threadId }));
      expect(q('chat-queue')).toBeNull();
    }
    expect(holdQueued.mock.calls).toEqual([[mine, 'a']]);
    threadId = mine;
    await mounted.rerender(element({ threadId }));
    vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId, events: [{ seq: 0, at: 1, event: { type: 'queueChanged', items: [message('a')] } }], cursor: null, hasOlder: false, wireSeq: seq } } as never);
    const setCaret = vi.spyOn(HTMLTextAreaElement.prototype, 'setSelectionRange');
    await act(async () => { await chatWire().setVisible(mine); });
    const edit = q('chat-queue-item-a').querySelector('textarea')!;
    expect([edit.value, field().value]).toEqual(['better', '']);
    // The field came up after the edit was known, and its text is continued at the end too.
    expect([setCaret.mock.contexts, setCaret.mock.calls]).toEqual([[edit], [[6, 6]]]);
    setCaret.mockRestore();
    await press(edit, 'Enter');
    expect(setQueue.mock.calls).toEqual([[mine, [{ ...message('a'), text: 'better' }]]]);
    expect(holdQueued).toHaveBeenLastCalledWith(mine, null);
  });

  it('gives the new text to the composer when the message went out while another chat was shown', async () => {
    const mine = threadId;
    await queued('a');
    await click(q('chat-queue-edit-a'));
    await typeInto(q('chat-queue-item-a').querySelector('textarea')!, 'new words');
    await show(`c${++threads}`);
    await mounted.rerender(element({ threadId }));
    threadId = mine;
    await queued();
    await mounted.rerender(element({ threadId }));
    expect([q('chat-queue'), field().value]).toEqual([null, 'new words']);
  });

  it('says that it waits after a stop, and goes on with the first message', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await work();
      await queued('a', 'b');
      const passed = () => act(async () => { vi.advanceTimersByTime(1000); });
      await passed();
      expect(q('chat-queue-resume')).toBeNull();
      // Without a reason it is empty for the style sheet too (`:empty` in composer.css).
      expect(q('chat-queue-wait').childNodes).toHaveLength(0);
      await push({ type: 'turnEnded', turnId: `${threadId}:1`, status: { status: 'interrupted' }, durationMs: 1 });
      expect(q('chat-queue-resume')).toBeNull(); // the next turn may begin in a moment
      await passed();
      expect(q('chat-queue-wait').textContent).toBe('Stopped, the queue waits for you');
      await click(q('chat-queue-resume'));
      expect(sendQueued.mock.calls).toEqual([[threadId, 'a']]);
      await push({ type: 'turnStarted', turnId: `${threadId}:2`, origin: 'queue' }, { type: 'queueChanged', items: [message('b')] });
      expect([q('chat-queue-resume'), q('chat-queue-wait').textContent]).toEqual([null, '']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not promise a message that a stop left behind for the end of the next turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const passed = () => act(async () => { vi.advanceTimersByTime(1000); });
      const items = (...parked: boolean[]) => push({ type: 'queueChanged', items: parked.map((is, i) => ({ ...message('abc'[i]), ...(is && { parked: true }) })) });
      const shown = () => [q('chat-queue').getAttribute('aria-label'), q('chat-queue-wait').textContent, q('chat-queue-resume') !== null];
      await work();
      await items(false, false);
      await push({ type: 'turnEnded', turnId: `${threadId}:1`, status: { status: 'interrupted' }, durationMs: 1 });
      await items(true, true);
      await passed();
      expect(shown()).toEqual(['Waiting to be sent (2)', 'Stopped, the queue waits for you', true]);
      // The user writes something new, and the agent works again.
      await push({ type: 'turnStarted', turnId: `${threadId}:2`, origin: 'user' });
      await passed();
      expect(shown()).toEqual(['Waiting to be sent (2)', 'The queue waits for you', true]);
      await items(false, true);
      expect(shown()).toEqual(['Waiting to be sent (2)', 'The queue waits for you', true]);
      await click(q('chat-queue-resume'));
      expect(sendQueued.mock.calls).toEqual([[threadId, 'b']]);
      await items(false);
      expect(shown()).toEqual(['Goes out when the agent is done', '', false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says that it waits for an edit once no turn runs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await work();
      await queued('a', 'b');
      await click(q('chat-queue-edit-a'));
      const passed = () => act(async () => { vi.advanceTimersByTime(1000); });
      await passed();
      expect(q('chat-queue-wait').textContent).toBe('');
      await push({ type: 'turnEnded', turnId: `${threadId}:1`, status: { status: 'completed' }, durationMs: 1 });
      await passed();
      expect([q('chat-queue-wait').textContent, q('chat-queue-resume')]).toEqual(['The queue waits until you finish editing', null]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the new text of a message that was sent while it was edited', async () => {
    await queued('a');
    await click(q('chat-queue-edit-a'));
    await typeInto(q('chat-queue-item-a').querySelector('textarea')!, 'new words');
    await queued();
    expect(q('chat-queue')).toBeNull();
    expect(field().value).toBe('new words');
  });
});

describe('a thread of the archive', () => {
  it('offers to remove its worktree, but not while it comes back', async () => {
    const { ChatView } = await import(/* @vite-ignore */ `${src}agent/ChatView`);
    Object.assign(window.mc.chat, { models: async () => ({ source: 'none', models: [] }) });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const card = async (more: object) => {
      await mounted.rerender(React.createElement(ChatView, { key: 'chat', thread: { ...thread(threadId), archived: true, ...more }, draft: null }));
      return q(`worktree-card-${threadId}`) !== null;
    };
    expect(await card({ status: 'stopped' })).toBe(true);
    expect(await card({ status: 'resuming' })).toBe(false);
    expect(await card({ status: 'starting' })).toBe(false);
    expect(await card({ status: 'working', archived: false })).toBe(false);
  });
});

describe('a chat that comes to the front', () => {
  it('takes the keyboard, but not from a code editor in an open dialog', async () => {
    const { ChatView } = await import(/* @vite-ignore */ `${src}agent/ChatView`);
    const { Dialog } = await import(/* @vite-ignore */ `${src}ui/Dialog`);
    Object.assign(window.mc.chat, { models: async () => ({ source: 'none', models: [] }) });
    const draft = { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: 'ask' };
    const view = (hasChat: boolean, isOpen: boolean) => React.createElement('div', null,
      React.createElement(Dialog, { key: 'form', open: isOpen, title: 'Form', onClose: () => undefined }, React.createElement('div', { 'data-testid': 'code', contentEditable: true, suppressContentEditableWarning: true, tabIndex: 0 })),
      hasChat && React.createElement(ChatView, { key: 'chat', thread: null, draft }));
    await mounted.rerender(view(false, true));
    await act(async () => q('code').focus());
    await mounted.rerender(view(true, true));
    expect(field()).not.toBeNull();
    expect(document.activeElement).toBe(q('code'));
    await mounted.rerender(view(false, false));
    await mounted.rerender(view(true, false));
    expect(document.activeElement).toBe(field());
  });
});

it('the conversation without the head of the chat works in a small window too', async () => {
  const { ChatConversation } = await import(/* @vite-ignore */ `${src}agent/ChatConversation`);
  const draft = { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: 'ask' };
  const box = () => document.querySelector('.chat-conversation')!;
  await mounted.rerender(React.createElement(ChatConversation, { thread: null, draft }));
  expect(box().classList).not.toContain('chat-conversation--compact');
  await mounted.rerender(React.createElement(ChatConversation, { thread: null, draft, isCompact: true }));
  expect(box().classList).toContain('chat-conversation--compact');
  expect(q('chat-view')).toBeNull();
  // The composer comes right behind the blank chat: that puts it in the middle.
  expect(box().querySelector('.chat-view__blank ~ .chat-dock')!.contains(field())).toBe(true);
});

describe('the toasts over a chat', () => {
  it('stand above its composer and above a request, as long as the user sees them', async () => {
    const { ChatView } = await import(/* @vite-ignore */ `${src}agent/ChatView`);
    const right = await import(/* @vite-ignore */ `${src}shell/rightPanelStore`);
    const { available } = right.useRightPanel.getState();
    Object.assign(window.mc.chat, { models: async () => [] });
    let resized = () => {};
    vi.stubGlobal('ResizeObserver', class { constructor(heard: () => void) { if (heard.name === 'measure') resized = heard; } observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('innerHeight', 900);
    /** Where the parts stand, from top to bottom. */
    let places: Record<string, [number, number]> = { 'chat-dock': [700, 876] };
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const [top, bottom] = places[this.className] ?? [0, 0];
      return new DOMRect(0, top, 0, bottom - top);
    });
    const lift = () => document.documentElement.style.getPropertyValue('--toast-lift');
    const move = (next: typeof places) => act(async () => { places = next; resized(); });
    const mode = (appMode: string) => act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode } })));
    try {
      await push({ type: 'userMessage', itemId: `${threadId}:1:0`, text: 'go', attachments: [] });
      const chat = React.createElement(ChatView, { key: 'chat', thread: thread(threadId), draft: null });
      await mounted.rerender(chat);
      expect(lift()).toBe('200px');
      // The field grows, then a request comes.
      await move({ 'chat-dock': [640, 876] });
      expect(lift()).toBe('260px');
      await move({ 'chat-dock': [640, 876], 'chat-pending': [500, 640] });
      expect(lift()).toBe('400px');
      // A request that leaves no room above it in a low window: they end above it all the same (ui/Toast.css has their upper end).
      vi.stubGlobal('innerHeight', 500);
      await move({ 'chat-dock': [316, 476], 'chat-pending': [106, 316] });
      expect(lift()).toBe('394px');
      vi.stubGlobal('innerHeight', 900);
      // Before the first message the composer is in the middle.
      await move({ 'chat-dock': [400, 500] });
      expect(lift()).toBe('0px');
      await move({ 'chat-dock': [700, 876] });
      await mode('cli');
      expect(lift()).toBe('');
      await mode('agent');
      expect(lift()).toBe('200px');
      // A panel that lies over the chat.
      await act(async () => { right.setChatOpen(true); right.useRightPanel.setState({ available: 640 }); right.openRight('files'); });
      expect(right.frameNow().over).toBe(true);
      expect(lift()).toBe('');
      await act(async () => { right.closeRight(); right.useRightPanel.setState({ available }); });
      expect(lift()).toBe('200px');
      await mounted.rerender(React.createElement('div'));
      expect(lift()).toBe('');
    } finally {
      box.mockRestore();
    }
  });
});

describe('library target', () => {
  it('is the composer on screen in Agent mode', async () => {
    const target = () => chatTarget.getLibraryChatTarget();
    expect(target()).toMatchObject({ threadId, title: `Title ${threadId}` });
    await write('see  now');
    field().setSelectionRange(4, 4);
    await act(async () => target().insert('note', { send: false }));
    expect(field().value).toBe('see note now');
    await act(async () => target().insert('go', { send: true }));
    expect(send).toHaveBeenCalledWith(threadId, input('go'), 'steer');
    expect(field().value).toBe('see note now');
    const mode = (appMode: string) => act(async () => store.update((s: any) => ({ ...s, settings: { ...s.settings, appMode } })));
    await mode('cli');
    expect(target()).toBeNull();
    await mode('agent');
    expect(target()).not.toBeNull();
    await mounted.rerender(element({}));
    expect(target()).toBeNull();
    expect(field()).toBeNull();
  });
});

describe('composer of a draft', () => {
  const draft = { agentRef: 'builtin:claude', projectId: 'p', model: null, permission: 'ask' };

  it('begins a chat with what was said and tells which one it became', async () => {
    const key = 'draft:builtin:claude:p';
    const became = vi.fn();
    const say = async (text: string) => { let is; await act(async () => { is = await speech.sendFromVoice(key, text, { onBegun: became }); }); return is; };
    // Its composer is not on the screen: the text waits there.
    expect([await say('early'), contentOf(key).text, onFirstSend.mock.calls]).toEqual([false, 'early', []]);
    await mounted.rerender(element({ draft }));
    await write('');
    onFirstSend.mockRejectedValueOnce(new ChatRequestError({ code: 'busy', message: 'x' }));
    expect([await say('refused'), field().value, became.mock.calls]).toEqual([false, 'refused', []]);
    await write('');
    onFirstSend.mockImplementationOnce(async (_input: object, onOpen: (id: string) => void) => { onOpen('t-new'); return 't-new'; });
    expect([await say('hello'), field().value, became.mock.calls]).toEqual([true, '', [['t-new']]]);
    expect(onFirstSend.mock.lastCall![0]).toEqual(input('hello'));
  });

  it('begins with what was said alone: what was written and added goes on in the field of the thread', async () => {
    const key = 'draft:builtin:claude:p';
    const say = (text: string) => act(async () => { await speech.sendFromVoice(key, text); });
    await mounted.rerender(element({ draft }));
    await write('maybe');
    onFirstSend.mockRejectedValueOnce(new ChatRequestError({ code: 'busy', message: 'x' }));
    await say('refused');
    expect(field().value).toBe('refused\nmaybe');
    const [{ changeContent }, { unsentOf }] = await Promise.all([import(/* @vite-ignore */ `${src}agent/composerContent`), import(/* @vite-ignore */ `${src}agent/composerDrafts`)]);
    await write('maybe');
    const picture = { kind: 'image', path: 'C:\\\\a.png', mime: 'image/png' };
    await act(async () => changeContent(key, { attachments: [picture], quotes: ['before'] }));
    const begun = `c${++threads}`;
    let isSaved = false;
    onFirstSend.mockImplementationOnce(async (_input: object, onOpen: (id: string) => void) => {
      isSaved = unsentOf(contentOf(key), false).text === 'maybe';
      onOpen(begun);
      return begun;
    });
    await say('sure');
    expect([onFirstSend.mock.lastCall![0], field().value, isSaved]).toEqual([input('sure'), '', true]);
    expect(contentOf(begun)).toMatchObject({ text: 'maybe', attachments: [picture], quotes: ['before'] });
    expect(contentOf(key)).toMatchObject({ text: '', attachments: [], kept: undefined });
    // Said while the user is on another page: neither text takes the place of the other.
    const { insertInto } = await import(/* @vite-ignore */ `${src}agent/composerInsert`);
    await act(async () => insertInto(begun, 'more', null));
    await show(begun);
    await mounted.rerender(element({ threadId: begun }));
    expect(field().value).toBe('maybe more');
  });

  it('starts the thread once and has the message in the chat until it started', async () => {
    let started = (_: string) => {};
    onFirstSend.mockReturnValueOnce(new Promise<string>((resolve) => { started = resolve; }));
    await mounted.rerender(element({ draft }));
    await write('hello');
    await press(field(), 'Enter');
    await press(field(), 'Enter');
    expect(onFirstSend.mock.calls).toEqual([[input('hello'), expect.any(Function)]]);
    expect([field().value, contentOf('draft:builtin:claude:p').sending]).toEqual(['', input('hello')]);
    expect(field().readOnly).toBe(true);
    await show(`c${++threads}`);
    await act(async () => started(threadId));
    expect(field().value).toBe('');
    await mounted.rerender(element({ threadId }));
    await press(field(), 'ArrowUp');
    expect(field().value).toBe('hello');
    await mounted.rerender(element({ draft }));
    onFirstSend.mockRejectedValueOnce(new Error('no agent'));
    await write('again');
    await press(field(), 'Enter');
    expect(field().value).toBe('again');
    expect(q('chat-failure').textContent).toBe('Something went wrongSzczegóły');
    onFirstSend.mockRejectedValueOnce(new ChatRequestError({
      code: 'capReached', key: 'Ten agent ma już 50 otwartych czatów. Zarchiwizuj nieużywany, aby otworzyć następny.',
    }));
    await press(field(), 'Enter');
    expect(q('chat-failure').textContent).toContain('50 open chats');
    expect(send).not.toHaveBeenCalled();
  });

  it('does not stop the start of its thread with the second click of two on the button that sends', async () => {
    let started = (_: string) => {};
    onFirstSend.mockReturnValueOnce(new Promise<string>((resolve) => { started = resolve; }));
    await mounted.rerender(element({ draft }));
    await write('hello');
    await click(q('chat-send'));
    await show(`c${++threads}`);
    await push({ type: 'starting', message: message('hello') });
    await act(async () => started(threadId));
    await mounted.rerender(element({ threadId }));
    await click(q('chat-stop'));
    expect(interrupt).not.toHaveBeenCalled();
    ahead += 500;
    await click(q('chat-stop'));
    expect(interrupt.mock.calls).toEqual([[threadId]]);
  });

  it('starts it also when the user is in another thread before the picture is there', async () => {
    let answer = (_: unknown) => {};
    media.addPath.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await mounted.rerender(element({ draft }));
    await write('look');
    await drop([file('ok.png')]);
    await press(field(), 'Enter');
    await mounted.rerender(element({ threadId }));
    expect(onFirstSend).not.toHaveBeenCalled();
    await act(async () => answer(kept('ok.png')));
    expect(onFirstSend.mock.calls).toEqual([[input('look', [picture('C:\\p\\ok.png')]), expect.any(Function)]]);
    await mounted.rerender(element({ draft }));
    expect([field().value, q('chat-attach-0')]).toEqual(['', null]);
  });

  it('keeps the message and every prompt of the Library that came while it was on its way', async () => {
    const prompt = (text: string) => act(async () => chatTarget.getLibraryChatTarget().insert(text, { send: false }));
    const paths = vi.spyOn(window.mc, 'pathsForFiles');
    /** A message with a file that is still read, and two prompts; gives what ends the read. */
    const sendAndGoOn = async () => {
      let answer = (_: string[]) => {};
      paths.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      await write('a long message');
      await drop([file('a.txt')]);
      await press(field(), 'Enter');
      await prompt('one');
      await prompt('two');
      expect([field().value, field().readOnly]).toEqual(['a long message', true]);
      return (found: string[]) => act(async () => answer(found));
    };
    await mounted.rerender(element({ draft }));
    // The file cannot be added: the message stays with the user.
    await (await sendAndGoOn())([]);
    expect([field().value, field().readOnly]).toEqual(['a long message\none\ntwo', false]);
    expect(onFirstSend).not.toHaveBeenCalled();
    await write('');
    // It is there: the message starts the thread, whose composer gets the prompts.
    let started = (_: string) => {};
    onFirstSend.mockReturnValueOnce(new Promise<string>((resolve) => { started = resolve; }));
    await (await sendAndGoOn())(['C:\\p\\a.txt']);
    expect(onFirstSend).toHaveBeenCalledOnce();
    expect(onFirstSend.mock.calls[0][0].text).not.toContain('one');
    await prompt('three');
    await show(`c${++threads}`);
    await act(async () => started(threadId));
    expect(field().value).toBe('');
    await mounted.rerender(element({ threadId }));
    expect(field().value).toBe('one\ntwo\nthree');
    // In a thread as well.
    await write('');
    await (await sendAndGoOn())(['C:\\p\\a.txt']);
    expect(send.mock.calls[0][1].text).not.toContain('one');
    expect(field().value).toBe('one\ntwo');
    paths.mockRestore();
  });
});
