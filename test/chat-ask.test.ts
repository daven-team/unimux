// @vitest-environment jsdom
/** The field of a chat together with the card above it: what a text in the field does while the agent asks. */
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isConsent } from '../src/renderer/src/agent/questionAnswer';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ApprovalRequest, ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/files', () => ({ openLocalFile: vi.fn(), openFile: vi.fn(), showTerminalTabs: vi.fn() }));
vi.mock('../src/renderer/src/terminalLinks', () => ({ confirmTerminalLink: vi.fn() }));

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let PendingApprovals: any; let Composer: any; let store: any; let toastRows: any;
let mounted: Mounted;
let threadId = '';
let threads = 0;
let seq = 0;
let ahead = 0;
const frames: Array<() => void> = [];
const listeners: Record<string, (change: unknown) => void> = {};
const calls: string[] = [];
const respond = vi.fn(); const answerQuestion = vi.fn(); const send = vi.fn();
const caps = { steer: true, interrupt: true, resume: true, fork: true, models: true, approvals: true, usage: true, limits: true, setMode: false };

beforeAll(async () => {
  Object.assign(window, { mc: {
    platform: 'win32',
    on: (channel: string, cb: (change: unknown) => void) => { listeners[channel] = cb; return () => undefined; },
    applyStateEdit: () => new Promise(() => undefined),
    skills: { list: async () => [] },
    chat: { respond, answerQuestion, send, holdQueued: async () => ({ ok: true }), setQueue: async () => ({ ok: true }), visible: vi.fn(), read: vi.fn(), list: async () => [] },
  } });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + ahead);
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  ({ PendingApprovals } = await load('agent/PendingApprovals'));
  ({ Composer } = await load('agent/Composer'));
  ({ toastRows } = await load('ui/Toast'));
  store = await load('store');
  await (await load('agent/threadIndex')).initThreadIndex();
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', appMode: 'agent' }, projects: [], snippets: [] }));
});

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const field = () => q('chat-composer') as HTMLTextAreaElement;
const push = (...events: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId, events }] });
  for (const f of frames.splice(0)) f();
});
const provider = (id: string, more: object = {}) => act(async () => listeners['chat:threads']({
  upserts: [{ id: threadId, agentRef: `builtin:${id}`, projectId: 'p', cwd: 'C:\\p', title: 'T', provider: id, status: 'working', createdAt: 1, updatedAt: 1, ...more }], removed: [],
}));
const click = (el: Element) => { ahead += 1000; return act(async () => { (el as HTMLElement).click(); }); };
const write = async (text: string) => { await act(async () => field().focus()); await typeInto(field(), text); };
const enter = (init: KeyboardEventInit = {}) => press(field(), 'Enter', init);
const options = [
  { id: 'once', label: 'Zezwól raz', kind: 'allowOnce' as const },
  { id: 'no', label: 'Odmów', kind: 'deny' as const },
];
const ask = async (more: Partial<ApprovalRequest> = {}) => {
  await push({ type: 'approval', request: { requestId: 'r1', kind: 'command', summary: 'npm test', details: { command: 'npm test', cwd: 'C:\\p' }, options, ...more } });
  ahead += 1000;
};
const answering = [{ id: 'answer', label: 'Odpowiedz', kind: 'answer' as const }, options[1]];
const which = { id: 'db', text: 'Which database?', choices: ['sqlite', 'postgres'] };
const askQuestion = (...questions: object[]) => ask({ kind: 'question', summary: 'x', details: null, options: answering, questions: questions as never });
const done = (requestId = 'r1') => push({ type: 'approvalDone', requestId, decision: { optionId: 'no', kind: 'deny', by: 'user' } });
const image = { kind: 'image', path: 'C:\\p\\a.png', mime: 'image/png' };
const message = (text: string) => [threadId, { text, attachments: [] }, 'steer'];

beforeEach(async () => {
  calls.length = 0;
  for (const [name, f] of Object.entries({ respond, answerQuestion, send })) f.mockReset().mockImplementation(async () => { calls.push(name); return { ok: true }; });
  threadId = `a${++threads}`;
  vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false, wireSeq: 0 } });
  await chatWire().setVisible(threadId);
  await provider('claude');
  mounted = await mount(React.createElement('div', null,
    React.createElement(PendingApprovals, { threadId }), React.createElement(Composer, { threadId, draft: null, onFirstSend: vi.fn() })));
  await push(
    { type: 'sessionReady', providerSessionId: 's', model: null, cwd: 'C:\\p', capabilities: caps },
    { type: 'turnStarted', turnId: `${threadId}:1`, origin: 'user' },
  );
});
afterEach(() => mounted.unmount());

describe('a question and the field', () => {
  it('takes the text as the answer, not as a message', async () => {
    await askQuestion(which);
    expect([field().placeholder, field().getAttribute('aria-label')]).toEqual(['Type your answer', 'Type your answer']);
    await write('mysql');
    expect(q('chat-send').getAttribute('aria-label')).toBe('Answer');
    expect(q('chat-held').textContent).toBe('');
    await enter();
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'answer', answers: { db: 'mysql' } }]]);
    expect([send.mock.calls.length, field().value]).toEqual([0, '']);
    expect(await axeViolations(mounted.container)).toEqual([]);
    // What the user adds before the card is gone is a message.
    await write('and be quick');
    await enter();
    expect([respond.mock.calls.length, send.mock.calls]).toEqual([1, [message('and be quick')]]);
  });

  it('takes it for a question that holds nobody up as well', async () => {
    await push({ type: 'itemStarted', item: { id: 'q1', turnId: `${threadId}:1`, startedAt: 1, endedAt: null, kind: 'question', state: 'open', questions: [which] } });
    await write('mysql');
    await enter();
    expect([answerQuestion.mock.calls, send.mock.calls.length]).toEqual([[[threadId, 'q1', { db: 'mysql' }]], 0]);
  });

  it('goes on to the next question, and the field keeps the focus', async () => {
    await askQuestion(which, { id: 'name', text: 'Which name?' });
    await write('mysql');
    await enter();
    expect([respond.mock.calls.length, field().value, field().placeholder, document.activeElement]).toEqual([0, '', 'Type your answer', field()]);
    await write('atlas');
    await enter();
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'answer', answers: { db: 'mysql', name: 'atlas' } }]]);
  });

  it('gives the text back when the answer did not go out', async () => {
    respond.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'gone' });
    await askQuestion(which);
    await write('mysql');
    await enter();
    expect([field().value, send.mock.calls.length]).toEqual(['mysql', 0]);
    expect(toastRows().at(-1).text).toContain('gone');
    await enter();
    expect(respond).toHaveBeenCalledTimes(2);
  });

  it('leaves the field to messages while a secret is asked for', async () => {
    await askQuestion({ id: 'key', text: 'Which key?', secret: true });
    expect(field().placeholder).toBe('Write to Claude Code');
    expect((q('question-own-key') as HTMLInputElement).type).toBe('password');
    await write('hunter2');
    await enter();
    expect([respond.mock.calls.length, send.mock.calls]).toEqual([0, [message('hunter2')]]);
  });

  it('is not answered by a picture, nor by a message that shall wait', async () => {
    const { changeContent } = await import('../src/renderer/src/agent/composerContent');
    await askQuestion(which);
    await write('like this');
    await act(async () => changeContent(threadId, { attachments: [image as never] }));
    await enter();
    await write('later');
    await enter({ ctrlKey: true });
    expect([respond.mock.calls.length, send.mock.calls.map((c) => [c[1].text, c[2]])]).toEqual([0, [['like this', 'steer'], ['later', 'queue']]]);
  });

  it('takes a text begun before it came for a message, unless the user says that it is the answer', async () => {
    await write('by the way');
    await askQuestion(which);
    await enter();
    expect([respond.mock.calls.length, send.mock.calls]).toEqual([0, [message('by the way')]]);
    await done();
    await write('mysql');
    await ask({ requestId: 'r2', kind: 'question', summary: 'x', details: null, options: answering, questions: [{ ...which, text: 'And now?' }] });
    await click(q('question-other-db'));
    expect(document.activeElement).toBe(field());
    await enter();
    expect(respond.mock.calls).toEqual([['r2', { optionId: 'answer', answers: { db: 'mysql' } }]]);
  });
});

describe('a permission and the field', () => {
  it('refuses with the words of the user, which go to Claude with the refusal', async () => {
    await ask();
    expect(field().placeholder).toBe('Say what to do instead');
    await write('yes, but use pnpm');
    expect(q('chat-send').getAttribute('aria-label')).toBe('Deny and send');
    await enter();
    expect(respond.mock.calls).toEqual([['r1', { optionId: 'no', note: 'yes, but use pnpm' }]]);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['codex', 'gemini', 'custom-mine'])('refuses first and sends the words after it with %s', async (id) => {
    await provider(id);
    await ask();
    await write('use pnpm');
    await enter();
    expect([calls, respond.mock.calls, send.mock.calls]).toEqual([['respond', 'send'], [['r1', { optionId: 'no', note: 'use pnpm' }]], [message('use pnpm')]]);
  });

  it('sends nothing after a refusal that did not go out', async () => {
    await provider('codex');
    respond.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'gone' });
    await ask();
    await write('use pnpm');
    await enter();
    expect([send.mock.calls.length, field().value]).toEqual([0, 'use pnpm']);
  });

  it('takes a text begun before the card for a message, and asks for other words only in an empty field', async () => {
    await write('and the docs');
    await ask();
    expect(field().placeholder).toBe('Write to Claude Code');
    expect(q('chat-held').textContent).toBe('The agent reads the message once you answer the request above.');
    await enter();
    expect([respond.mock.calls.length, send.mock.calls]).toEqual([0, [message('and the docs')]]);
    expect(field().placeholder).toBe('Say what to do instead');
  });

  it('sends no yes, and says which button says it', async () => {
    await ask();
    await write('Tak!');
    await enter();
    expect([respond.mock.calls.length, send.mock.calls.length, field().value]).toEqual([0, 0, 'Tak!']);
    expect(q('chat-held').textContent).toBe('To agree, click Allow');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await write('Tak!, but later');
    expect(q('chat-held').textContent).toBe('');
    await done();
    await ask({ requestId: 'r2', kind: 'plan', summary: 'x', details: '1. a' });
    await write('');
    await write('ok');
    await enter();
    expect(q('chat-held').textContent).toBe('To agree, click Approve');
    // Later it is an ordinary message.
    await enter({ ctrlKey: true });
    expect(send.mock.calls.map((c) => c[2])).toEqual(['queue']);
  });

  it('gives a message for a member of a group to that one', async () => {
    Object.assign(window.mc.chat, { channels: { list: async () => [] } });
    await provider('claude', { channelId: 'ch' });
    await ask();
    await write('@reviewer look');
    await enter();
    expect([respond.mock.calls.length, send.mock.calls]).toEqual([0, [message('@reviewer look')]]);
  });

  it('knows a yes in every language of the app, and nothing more', () => {
    for (const yes of ['tak', 'OK.', 'Zgoda', 'zezwól', 'yes', 'go ahead!', 'ja', 'In Ordnung', 'sí', 'vale', 'oui', 'd\u2019accord', 'Bien s\u00fbr', 'sim', 'est\u00e1 bem', '\u{1f44d}', '\u{1f44d}\u{1f3fd}']) expect([yes, isConsent(yes)]).toEqual([yes, true]);
    for (const no of ['nie', 'no', 'nein', 'non', 'n\u00e3o', 'tak, ale u\u017cyj pnpm', 'ok?? why', '', '\u{1f44e}', '...']) expect([no, isConsent(no)]).toEqual([no, false]);
  });
});

describe('waiting messages under a card', () => {
  const queued = (...ids: string[]) => push({ type: 'queueChanged', items: ids.map((id) => ({ id, text: id.toUpperCase(), attachments: [], createdAt: 1 })) });
  const controls = () => [...mounted.container.querySelectorAll('button, input, textarea')];

  it('are one line, which opens', async () => {
    await queued('a', 'b');
    expect(q('chat-queue-item-a')).not.toBeNull();
    await ask();
    expect([q('chat-queue'), q('chat-queue-line').textContent]).toEqual([null, 'Waiting messages: 2']);
    // No, yes, the line, the plus, the field and the button that stops.
    expect(controls()).toHaveLength(6);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('chat-queue-line'));
    expect([q('chat-queue-line'), document.activeElement]).toEqual([null, q('chat-queue-edit-a')]);
    await done();
    await ask({ requestId: 'r2' });
    expect(q('chat-queue-line')).not.toBeNull();
  });

  it('stay open while one of them is edited', async () => {
    await queued('a');
    await click(q('chat-queue-edit-a'));
    await ask();
    expect(q('chat-queue-item-a').querySelector('textarea')).not.toBeNull();
  });

  it('leaves a question with two choices a handful of controls', async () => {
    await askQuestion(which);
    // Two choices, something else, skip, the plus, the field and the button that stops.
    expect(controls()).toHaveLength(7);
  });
});
