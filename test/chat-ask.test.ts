// @vitest-environment jsdom
/** The field of a chat together with the card above it: what a text in the field does while the agent asks. */
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isConsent } from '../src/renderer/src/agent/questionAnswer';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ApprovalRequest, ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/files', async (original) => ({ ...await original<object>(), openLocalFile: vi.fn(), openFile: vi.fn(), showTerminalTabs: vi.fn() }));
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
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', agentModeNoticeSeen: true, appMode: 'agent' }, projects: [], snippets: [] }));
  await import(/* @vite-ignore */ `${src}agent/mainHost`);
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
    expect(q('chat-send').getAttribute('aria-label')).toBe('Reply');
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

describe('the card of a question and what is written for it', () => {
  const some = { id: 'm', text: 'Which ones?', choices: ['a1', 'b1'], multiSelect: true };
  const answers = () => respond.mock.calls.map((c) => c[1].answers);
  const isDisabled = (testId: string) => (q(testId) as HTMLButtonElement).disabled;

  it('takes no draft from before for the next question of a set', async () => {
    await write('by the way');
    await askQuestion(which, { id: 'name', text: 'Which name?' });
    await click(q('question-choice-db-0'));
    q('question-next-r1').focus();
    await click(q('question-next-r1'));
    // The caret is there, and the draft is still a message.
    expect(document.activeElement).toBe(field());
    expect(q('chat-send').getAttribute('aria-label')).toBe('Send message');
    await click(q('question-submit-r1'));
    expect([answers(), field().value]).toEqual([[{ db: 'sqlite' }], 'by the way']);
  });

  it('takes the words along with its button, beside several choices and in place of the only one', async () => {
    await askQuestion(some);
    expect(isDisabled('question-submit-r1')).toBe(true);
    await click(q('question-other-m'));
    await write('also c');
    expect(isDisabled('question-submit-r1')).toBe(false);
    await click(q('question-choice-m-0'));
    await click(q('question-submit-r1'));
    expect([answers(), field().value]).toEqual([[{ m: ['a1', 'also c'] }], '']);
    await done();
    await ask({ requestId: 'r2', kind: 'question', summary: 'x', details: null, options: answering, questions: [which, { ...which, id: 'on' }] });
    await click(q('question-choice-db-0'));
    await click(q('question-other-db'));
    await write('mysql');
    await click(q('question-next-r2'));
    // The one that is said last counts.
    await write('mysql');
    await click(q('question-choice-on-1'));
    await click(q('question-submit-r2'));
    expect([answers()[1], field().value]).toEqual([{ db: 'mysql', on: 'postgres' }, 'mysql']);
  });

  it('keeps what is written while the words are on their way, and gives them back when they stay', async () => {
    let answer = (_: unknown) => {};
    respond.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await askQuestion(some);
    await write('also c');
    await click(q('question-submit-r1'));
    expect(field().value).toBe('');
    await act(async () => answer({ ok: false, code: 'failed', message: 'gone' }));
    expect([field().value, q('chat-send').getAttribute('aria-label')]).toEqual(['also c', 'Reply']);
    respond.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await click(q('question-submit-r1'));
    await write('by the way');
    await act(async () => answer({ ok: true }));
    expect([answers(), field().value]).toEqual([[{ m: ['also c'] }, { m: ['also c'] }], 'by the way']);
  });

  it('gives an answer in words back after "Back"', async () => {
    await askQuestion(some, { id: 'name', text: 'Which name?' }, which);
    await write('oops');
    await enter();
    await write('atlas');
    await enter();
    await click(q('question-back-r1'));
    expect(q('question-other-m')).toBeNull();
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('question-clear-name'));
    expect([q('question-clear-name'), document.activeElement]).toEqual([null, field()]);
    await click(q('question-back-r1'));
    const other = () => q('question-other-m').getAttribute('aria-pressed');
    expect(other()).toBe('true');
    await click(q('question-choice-m-0'));
    await click(q('question-other-m'));
    expect(other()).toBe('false');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('question-next-r1'));
    await click(q('question-next-r1'));
    await click(q('question-choice-db-0'));
    await click(q('question-submit-r1'));
    expect(answers()).toEqual([{ m: ['a1'], db: 'sqlite' }]);
  });

  it('knows a choice by its name alone, never by the number of its row', async () => {
    await askQuestion(which, some, { ...which, id: 'on' }, { ...which, id: 'lang' });
    await write('2');
    await enter();
    await click(q('question-choice-m-0'));
    await write('a');
    await enter();
    await write('Postgres');
    await enter();
    await write('C');
    await enter();
    // "C" is a language and "2" may be a count: both are words of the user.
    expect(answers()).toEqual([{ db: '2', m: ['a1', 'a'], on: 'postgres', lang: 'C' }]);
  });

  it('says when it skips a whole form, and else only the question on screen', async () => {
    await askQuestion(which, some);
    expect(q('approval-option-no').textContent).toBe('Skip');
    await done();
    await ask({ requestId: 'r2', kind: 'question', summary: 'x', details: { server: 'shop' }, options: answering, questions: [which, some] });
    expect(q('approval-option-no').textContent).toBe('Skip all');
  });

  it('leaves the field to messages while a choice is on its way', async () => {
    answerQuestion.mockReturnValueOnce(new Promise(() => undefined));
    await push({ type: 'itemStarted', item: { id: 'q1', turnId: `${threadId}:1`, startedAt: 1, endedAt: null, kind: 'question', state: 'open', questions: [some] } });
    await click(q('question-choice-m-0'));
    await click(q('question-submit-q1'));
    await write('and use version 3');
    await enter();
    expect([answerQuestion.mock.calls.length, send.mock.calls, field().value]).toEqual([1, [message('and use version 3')], '']);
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
    // The message says it: the refusal does not say it once more.
    expect([calls, respond.mock.calls, send.mock.calls]).toEqual([['respond', 'send'], [['r1', { optionId: 'no' }]], [message('use pnpm')]]);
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
    expect(q('chat-held').textContent).toBe('This will be sent as a refusal');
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

  it('names the button as it is drawn, and none where there is none', async () => {
    await provider('gemini');
    await ask({ options: [{ id: 'all', label: 'Allow all edits', kind: 'allowSession' }, { id: 'ok', label: 'Yes, proceed', kind: 'allowOnce' }, { id: 'no', label: 'No (esc)', kind: 'deny' }] });
    await write('tak');
    expect(q('chat-held').textContent).toBe('To agree, click Yes, proceed');
    await write('');
    await done();
    await ask({ requestId: 'r2', options: [{ id: 's', label: 'Zezwalaj na to polecenie w tej sesji', kind: 'allowSession', labelParams: { tool: 'Bash' } }, options[1]] });
    await write('tak');
    expect(q('chat-held').textContent).toBe('To agree, click Allow this command in this session');
    await write('');
    await done('r2');
    await ask({ requestId: 'r3', options: [options[1]] });
    await write('tak');
    expect(q('chat-held').textContent).toBe('This will be sent as a refusal');
  });

  it('forgets a yes in words once its button is pressed', async () => {
    await ask();
    await write('tak');
    await enter();
    await click(q('approval-option-once'));
    expect([respond.mock.calls, field().value]).toEqual([[['r1', { optionId: 'once' }]], '']);
    await done();
    await ask({ requestId: 'r2' });
    expect(field().placeholder).toBe('Say what to do instead');
    // Other words stay: nobody has read them yet.
    await write('tak, but later');
    await click(q('approval-option-once'));
    expect(field().value).toBe('tak, but later');
  });

  it('refuses with no text that the user did not write for it', async () => {
    const { useAgentUi } = await import(/* @vite-ignore */ `${src}agent/agentUi`);
    const seedRequest = (key: string, text: string): void => useAgentUi.setState({ composerSeed: { key, text } });
    await ask();
    await act(async () => seedRequest(threadId, 'Commit the changes'));
    expect([field().value, q('chat-send').getAttribute('aria-label')]).toEqual(['Commit the changes', 'Send message']);
    await enter();
    expect([respond.mock.calls.length, send.mock.calls]).toEqual([0, [message('Commit the changes')]]);
    // Nor with one that takes the place of a refusal.
    await write('no, use');
    await act(async () => seedRequest(threadId, 'Commit the changes'));
    await enter();
    expect([respond.mock.calls.length, send.mock.calls.length]).toEqual([0, 2]);
  });

  it.each([{}, { ctrlKey: true }])('refuses with no message that came back unsent %o', async (key) => {
    await write('and the docs');
    await ask();
    send.mockResolvedValueOnce({ ok: false, code: 'failed', message: 'gone' });
    await enter(key);
    expect(field().value).toBe('and the docs');
    await enter();
    expect([respond.mock.calls.length, send.mock.calls.length]).toEqual([0, 2]);
  });

  it('refuses with no edit of a waiting message that lost its place', async () => {
    await push({ type: 'queueChanged', items: [{ id: 'a', text: 'A', attachments: [], createdAt: 1 }] });
    await click(q('chat-queue-edit-a'));
    await ask();
    await typeInto(q('chat-queue-item-a').querySelector('textarea')!, 'new words');
    await push({ type: 'queueChanged', items: [] });
    expect(field().value).toBe('new words');
    await enter();
    expect([respond.mock.calls.length, send.mock.calls]).toEqual([0, [message('new words')]]);
  });

  it('says what the button does with a picture and with a message for a member', async () => {
    const { changeContent } = await import('../src/renderer/src/agent/composerContent');
    const says = () => [q('chat-send').getAttribute('aria-label'), q('chat-held').textContent];
    const isMessage = ['Send message', 'The agent reads the message once you answer the request above.'];
    await ask();
    await write('like this');
    expect(says()).toEqual(['Deny and send', 'This will be sent as a refusal']);
    await act(async () => changeContent(threadId, { attachments: [image as never] }));
    expect(says()).toEqual(isMessage);
    await act(async () => changeContent(threadId, { attachments: [] }));
    expect(says()[0]).toBe('Deny and send');
    Object.assign(window.mc.chat, { channels: { list: async () => [] } });
    await provider('claude', { channelId: 'ch' });
    await write('@reviewer look');
    expect(says()).toEqual(isMessage);
  });

  it('takes what is written while its answer is on its way for a message', async () => {
    let answer = (_: unknown) => {};
    respond.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await ask();
    await click(q('approval-option-once'));
    await write('and use version 3');
    expect(q('chat-send').getAttribute('aria-label')).toBe('Send message');
    // Also when the answer did not go out after all.
    await act(async () => answer({ ok: false, code: 'failed', message: 'gone' }));
    expect(q('chat-send').getAttribute('aria-label')).toBe('Send message');
    await enter();
    expect([respond.mock.calls.length, send.mock.calls]).toEqual([1, [message('and use version 3')]]);
    expect(field().placeholder).toBe('Say what to do instead');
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
    for (const yes of ['tak', 'OK.', 'Zgoda', 'zezwól', 'yes', 'go ahead!', 'ja', 'In Ordnung', 'sí', 'vale', 'oui', 'd\u2019accord', 'Bien s\u00fbr', 'sim', 'est\u00e1 bem', '\u{1f44d}', '\u{1f44d}\u{1f3fd}',
      'tak, zrób to', 'tak proszę', 'ok, dawaj', 'tak tak', 'ok dzięki', 'yes please', 'ok go ahead', 'działaj', 'ja, bitte', 'oui, merci', "oui, s'il te plaît",
      'proceed', 'continue', 'kontynuuj', 'weiter', 'accept', 'confirm', '> run it?\n\ntak']) expect([yes, isConsent(yes)]).toEqual([yes, true]);
    for (const no of ['nie', 'no', 'nein', 'non', 'n\u00e3o', 'tak, ale u\u017cyj pnpm', 'ok?? why', '', 'dzięki', 'nie, dzięki', 'yes, but use pnpm', '> tak\n\nnie', '\u{1f44e}', '...']) expect([no, isConsent(no)]).toEqual([no, false]);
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
    // No, yes, the line, the plus, the field, the two buttons of the voice and the button that stops.
    expect(controls()).toHaveLength(8);
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('chat-queue-line'));
    expect([q('chat-queue-line'), document.activeElement]).toEqual([null, q('chat-queue-edit-a')]);
    await done();
    await ask({ requestId: 'r2' });
    expect(q('chat-queue-line')).not.toBeNull();
  });

  it('fold again with their button, and when another card comes', async () => {
    await queued('a', 'b');
    await ask();
    await ask({ requestId: 'r2' });
    await click(q('chat-queue-line'));
    expect(q('chat-queue-fold').getAttribute('aria-expanded')).toBe('true');
    expect(await axeViolations(mounted.container)).toEqual([]);
    await click(q('chat-queue-fold'));
    // The focus was on the row that is gone.
    expect(document.activeElement).toBe(q('chat-queue-line'));
    await click(q('chat-queue-line'));
    await done();
    expect([q('chat-queue'), document.activeElement]).toEqual([null, q('chat-queue-line')]);
    await click(q('chat-queue-line'));
    await click(q('chat-queue-edit-a'));
    await ask({ requestId: 'r3' });
    await done('r2');
    expect([q('chat-queue-fold'), q('chat-queue-item-a').querySelector('textarea')]).toEqual([null, expect.anything()]);
  });

  it('stay open while one of them is edited', async () => {
    await queued('a');
    await click(q('chat-queue-edit-a'));
    await ask();
    expect(q('chat-queue-item-a').querySelector('textarea')).not.toBeNull();
  });

  it('leaves a question with two choices a handful of controls', async () => {
    await askQuestion(which);
    // Two choices, something else, skip, the plus, the field, the two buttons of the voice and the button that stops.
    expect(controls()).toHaveLength(9);
  });
});
