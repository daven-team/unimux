// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountWindows, limitResetAt, limitTimeText, nextInput, nextStepOf, queueWait } from '../src/renderer/src/agent/nextStep';
import { applyEvents, createThreadModel, rowsOf, type ThreadModel } from '../src/renderer/src/agent/threadModel';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ChatThread, ThreadPage } from '../src/shared/chat';
import type { ChatItem, FailKind, ThreadEvent, TurnStatus } from '../src/shared/chatEvents';
import type { LimitWindow, ProviderUsage } from '../src/shared/usage';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const limitResetText = (windows: LimitWindow[], now: number, language: 'pl', model?: string | null) => {
  const at = limitResetAt(windows, now, model);
  return at === null ? null : limitTimeText(at, now, language);
};
const failed = (kind: FailKind = 'provider'): TurnStatus => ({ status: 'failed', kind, message: 'overloaded' });
const interrupted: TurnStatus = { status: 'interrupted' };
const picture = { kind: 'image' as const, path: 'a.png', mime: 'image/png' };

function events(t: string) {
  const id = (n: number) => `${t}:${n}`;
  return {
    begin: (n: number, text = 'fix it', attachments: (typeof picture)[] = []): ThreadEvent[] => [
      { type: 'turnStarted', turnId: id(n), origin: 'user' },
      { type: 'userMessage', itemId: `${id(n)}:0`, text, attachments },
    ],
    did: (n: number, kind: 'command' | 'reasoning' = 'command'): ThreadEvent => ({
      type: 'itemCompleted',
      item: {
        id: `${id(n)}:9`, turnId: id(n), startedAt: 1, endedAt: 2,
        ...(kind === 'command' ? { kind, command: 'ls', cwd: '/', exitCode: 0, outputTail: '', durationMs: 1 } : { kind, text: 'hm' }),
      } as ChatItem,
    }),
    end: (n: number, status: TurnStatus): ThreadEvent => ({ type: 'turnEnded', turnId: id(n), status, durationMs: 5 }),
  };
}
const { begin, did, end } = events('t');
const ended = (reason: 'crashed' | 'exit'): ThreadEvent => ({ type: 'sessionEnded', reason });
const crashNotice = (key: string): ThreadEvent => ({ type: 'notice', level: 'warning', key, params: {} });
const CRASHED = 'Proces dostawcy zakończył się w trakcie odpowiedzi. Następna wiadomość wznowi rozmowę.';
const queueOf = (...texts: string[]): ThreadEvent => ({ type: 'queueChanged', items: texts.map((text) => ({ id: text, text, attachments: [], createdAt: 1 })) });
const model = (...all: (ThreadEvent | ThreadEvent[])[]): ThreadModel => applyEvents(createThreadModel('t'), all.flat(), { visible: true });
const cutOff = (m: ThreadModel) => [...m.entries.values()].flatMap((e) => (e.kind === 'turnEnd' && e.isCutOff ? [e.turnId] : []));
const notices = (m: ThreadModel) => [...m.entries.values()].flatMap((e) => (e.kind === 'notice' ? [e.key] : []));

describe('what the user can do after a turn', () => {
  it('sends the message again when the agent did nothing with it, else lets it go on', () => {
    const again = { step: 'again', input: { text: 'fix it', attachments: [picture] } };
    const goOn = { step: 'goOn', input: { text: 'continue', attachments: [] } };
    for (const status of [failed(), failed('limit'), failed('auth'), failed('process-exited'), interrupted]) {
      expect(nextInput(model(begin(1, 'fix it', [picture]), end(1, status)), 't:1')).toEqual(again);
      expect(nextInput(model(begin(1, 'fix it', [picture]), did(1, 'reasoning'), end(1, status)), 't:1')).toEqual(again);
      expect(nextInput(model(begin(1, 'fix it', [picture]), did(1), end(1, status)), 't:1')).toEqual(goOn);
    }
    // Without its beginning, or of a turn the provider began, nobody knows a message.
    expect(nextInput(model(end(1, interrupted)), 't:1')).toEqual(goOn);
    expect(nextInput(model(begin(1), end(1, { status: 'completed' }), { type: 'turnStarted', turnId: 't:2', origin: 'user' }, end(2, failed())), 't:2')).toEqual(goOn);
  });

  it('goes on after a turn that got as far as a question, also one that opened behind its end', () => {
    const asks = (state: 'open' | 'closed'): ThreadEvent => ({
      type: state === 'open' ? 'itemStarted' : 'itemCompleted',
      item: { id: 'ask', turnId: 't:1', startedAt: 1, endedAt: state === 'open' ? null : 2, kind: 'question', questions: [{ id: 'db', text: 'Which?' }], state } as ChatItem,
    });
    for (const all of [[...begin(1), asks('open'), end(1, failed())], [...begin(1), end(1, failed()), asks('open')], [...begin(1), end(1, failed()), asks('open'), asks('closed')]]) {
      expect(nextInput(model(all), 't:1')).toEqual({ step: 'goOn', input: { text: 'continue', attachments: [] } });
    }
  });

  it('takes what was said into the turn along, but not what is back in the queue', () => {
    const steered: ThreadEvent = { type: 'userMessage', itemId: 't:1:1', text: 'and the tests', attachments: [] };
    expect(nextInput(model(begin(1), steered, end(1, failed())), 't:1')!.input.text).toBe('fix it\n\nand the tests');
    expect(nextInput(model(begin(1), steered, end(1, failed()), queueOf('and the tests')), 't:1')!.input.text).toBe('fix it');
  });

  it('is offered only for the last turn, and not while something is on its way', () => {
    const stopped = [...begin(1), end(1, failed())];
    expect(nextStepOf(model(stopped), 't:1')).toBe('again');
    expect(nextStepOf(model(stopped, crashNotice('x')), 't:1')).toBe('again');
    expect(nextStepOf(model(begin(1), end(1, { status: 'completed' })), 't:1')).toBeNull();
    expect(nextStepOf(model(stopped, begin(2)), 't:1')).toBeNull();
    const second = model(stopped, begin(2), end(2, failed()));
    expect([nextStepOf(second, 't:1'), nextStepOf(second, 't:2')]).toEqual([null, 'again']);
    expect(nextStepOf(model(stopped, { type: 'starting', message: { id: 'a', text: 'a', attachments: [], createdAt: 1 } }), 't:1')).toBeNull();
    // A message for the members of a channel came after it.
    expect(nextStepOf(model(stopped, { type: 'userMessage', itemId: 'x', text: '@a go', attachments: [] }), 't:1')).toBeNull();
  });

  it('knows a turn that the end of unimux cut off from one the user stopped', () => {
    const cut = model(begin(1), end(1, interrupted), ended('crashed'));
    expect([cutOff(cut), notices(cut)]).toEqual([['t:1'], []]);
    const stopped = model(begin(1), end(1, interrupted), ended('exit'));
    expect([cutOff(stopped), notices(stopped)]).toEqual([[], []]);
    // The process crashed later, at rest: the service says so, and unimux went on.
    const loop = 'Proces dostawcy padł 3 razy w ciągu minuty. Sprawdź diagnostykę i wyślij wiadomość, aby spróbować ponownie.';
    for (const key of [CRASHED, loop]) {
      const crashed = model(begin(1), end(1, interrupted), ended('crashed'), crashNotice(key));
      expect([cutOff(crashed), notices(crashed)]).toEqual([[], [key]]);
    }
    const midTurn = model(begin(1), end(1, failed('process-exited')), ended('crashed'), crashNotice(CRASHED));
    // The end of the turn tells of the crash.
    expect([cutOff(midTurn), notices(midTurn)]).toEqual([[], []]);
  });

  it('says why the queue stands still', () => {
    expect(queueWait(model(begin(1)))).toBeNull();
    const queued = (parked?: boolean): ThreadEvent => ({ type: 'queueChanged', items: [{ id: 'q', text: 'q', attachments: [], createdAt: 1, parked }] });
    expect([queued(), queued(true)].map((items) => queueWait(model(begin(1), items)))).toEqual([null, 'Kolejka czeka na Ciebie']);
    expect(queueWait(model(begin(1), end(1, interrupted)))).toBe('Zatrzymano, kolejka czeka na Ciebie');
    expect(queueWait(model(begin(1), end(1, failed())))).toBe('Ostatnia tura się nie udała, kolejka czeka na Ciebie');
    expect(queueWait(model(begin(1), end(1, interrupted), ended('crashed')))).toBe('Kolejka czeka na Ciebie');
    expect(queueWait(model())).toBe('Kolejka czeka na Ciebie');
  });

  it('tells when the limit is over: once every full window starts anew', () => {
    const now = new Date(2026, 11, 24, 12, 0).getTime();
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 30).getTime() / 1000;
    const window = (kind: LimitWindow['kind'], usedPercent: number, resetsAt: number) => ({ kind, usedPercent, resetsAt });
    expect(limitResetText([window('5h', 100, at(24, 15)), window('7d', 60, at(28, 9))], now, 'pl')).toBe('15:30');
    expect(limitResetText([window('5h', 100, at(24, 15)), window('7d', 100, at(28, 9))], now, 'pl')).toMatch(/28.*09:30/);
    expect(limitResetText([window('5h', 90, at(24, 15)), window('7d', 100, at(24, 9))], now, 'pl')).toBeNull();
    // The week of one model says nothing about another one.
    const both = [window('5h', 100, at(24, 15)), window('7d-opus', 100, at(28, 9))];
    for (const model of [null, 'default', 'claude-sonnet-5', 'haiku']) expect(limitResetText(both, now, 'pl', model)).toBe('15:30');
    expect(limitResetText(both, now, 'pl', 'claude-opus-5')).toMatch(/28.*09:30/);
    expect(limitResetText(both.slice(1), now, 'pl', null)).toMatch(/28.*09:30/);
    expect(limitResetText(both.slice(1), now, 'pl', 'sonnet')).toBeNull();
  });

  it('knows the limits of the account the chats use, not of a saved one', () => {
    const card = (accountId: string, more: Partial<ProviderUsage>): ProviderUsage => ({
      accountId, provider: 'claude', status: 'ok', windows: [{ id: '5h', usedPercent: 10, resetsAt: 1 }], fetchedAt: 1, source: 'live', ...more,
    });
    const full = { windows: [{ id: '5h' as const, usedPercent: 100, resetsAt: 9 }] };
    const saved = card('claude:x', { managed: true, ...full });
    expect(accountWindows({ providers: [saved] }, 'claude')).toEqual([]);
    expect(accountWindows({ providers: [saved, card('claude:main', {})] }, 'claude')).toMatchObject([{ kind: '5h', usedPercent: 10 }]);
    expect(accountWindows({ providers: [card('codex:main', { provider: 'codex' }), card('claude:main', full)] }, 'claude')).toMatchObject([{ kind: '5h', usedPercent: 100 }]);
  });
});

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
let React: any; let ChatRowView: any; let store: any; let threadIndex: any; let limits: any; let contents: any;
let mounted: Mounted | null = null;
let t = '';
let count = 0;
let seq = 0;
const goOn = vi.fn();
const [resumeAtReset, cancelResume, send, respond] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
let providers: object[] = [];
/** Everyone who listens, by channel. */
const all: Record<string, Set<(change: unknown) => void>> = {};
let usage: { providers: Partial<ProviderUsage>[] } = { providers: [] };
const heardUsage = (state: unknown) => { for (const heard of all['usage:state'] ?? []) heard(state); };
const frames: Array<() => void> = [];
const listeners: Record<string, (change: unknown) => void> = {};

beforeAll(async () => {
  document.documentElement.lang = 'en';
  Object.assign(window, {
    mc: {
      platform: 'win32', features: async () => ({ agentMode: true }), clipboardWrite: vi.fn(), applyStateEdit: () => new Promise(() => undefined),
      on: (channel: string, cb: (change: unknown) => void) => { listeners[channel] = cb; (all[channel] ??= new Set()).add(cb); return () => { all[channel].delete(cb); }; },
      providers: { list: async () => providers }, swapPending: async () => null,
      getUsage: async () => usage,
      chat: { goOn, resumeAtReset, cancelResume, send, respond, visible: vi.fn(), read: vi.fn(), list: async () => [], diagnostics: vi.fn(), limits: async () => ({}), media: { keepDrafts: vi.fn() } },
    },
  });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  React = await import('react');
  const load = (path: string) => import(/* @vite-ignore */ src + path);
  ({ ChatRowView } = await load('agent/cards/ChatRowView'));
  store = await load('store');
  threadIndex = await load('agent/threadIndex');
  limits = await load('shell/extraLimits');
  contents = await load('agent/composerContent');
  await (await load('features')).loadFeatures();
  await threadIndex.initThreadIndex();
  store.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en', appMode: 'agent' } }));
});
beforeEach(() => { for (const call of [goOn, resumeAtReset, cancelResume, send, respond]) call.mockReset().mockResolvedValue({ ok: true }); });
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const push = (...all: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId: t, events: all }] });
  for (const f of frames.splice(0)) f();
});
/** The rows of a thread whose log has these events. */
async function show(provider: string, make: (e: ReturnType<typeof events>) => (ThreadEvent | ThreadEvent[])[]) {
  t = `n${++count}`;
  await act(async () => listeners['chat:threads']({ upserts: [{ id: t, provider, agentRef: `builtin:${provider}`, projectId: 'p', cwd: 'C:\\p', status: 'idle', title: '', updatedAt: 1 } as Partial<ChatThread>], removed: [] }));
  const log = make(events(t)).flat().map((event, i) => ({ seq: i, at: 1, event }));
  const page: ThreadPage = { threadId: t, events: log, cursor: null, hasOlder: false, wireSeq: seq } as ThreadPage;
  vi.mocked(window.mc.chat.read).mockResolvedValue({ ok: true, page });
  await chatWire().setVisible(t);
  const rows = rowsOf(chatWire().store(t).get());
  mounted = await mount(React.createElement('div', null, rows.map((row) => React.createElement(ChatRowView, { key: row.key, threadId: t, row }))));
}

/** How the text of a row reads without its buttons. */
const sentence = (testId: string) => q(testId).querySelector('.ui-problem__text')!.textContent;
const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent);
const input = { text: 'fix it', attachments: [] };

describe('a turn that failed', () => {
  it.each<[FailKind, string, string, string]>([
    ['process-exited', 'Claude Code stopped working.', 'chat-next', 'Continue'],
    ['provider', 'Claude Code did not answer.', 'chat-next', 'Try again'],
    ['protocol', 'Claude Code did not answer.', 'chat-next', 'Try again'],
    ['auth', 'Sign in to Claude Code to keep writing.', 'chat-sign-in', 'Sign in'],
    ['version', 'Update Claude Code to keep writing.', 'chat-provider-update', 'Update'],
  ])('%s: one sentence and one button, read out once', async (kind, words, button, label) => {
    await show('claude', (e) => [e.begin(1), e.end(1, failed(kind))]);
    const row = `chat-error-${t}:1`;
    const id = button === 'chat-next' ? `chat-next-${t}:1` : button;
    expect(sentence(row)).toBe(words);
    expect(alerts()).toEqual([words]);
    expect([...q(row).querySelectorAll('button')].map((el) => el.textContent)).toEqual([label, 'Details']);
    expect(await axeViolations(mounted!.container)).toEqual([]);
    if (button === 'chat-next') {
      await click(q(id));
      expect(goOn.mock.calls).toEqual([[t, `${t}:1`, input]]);
    }
    // The next turn takes the button away, and the sentence stays.
    await push(...events(t).begin(2));
    expect(q(id)).toBeNull();
    expect(sentence(row)).toBe(words);
  });

  it('keeps the raw words and the diagnostics behind a click', async () => {
    await show('claude', (e) => [e.begin(1), e.end(1, failed())]);
    expect(mounted!.container.textContent).not.toContain('overloaded');
    const button = (label: string) => [...mounted!.container.querySelectorAll('button')].find((el) => el.textContent === label)!;
    await click(button('Details'));
    expect(mounted!.container.textContent).toContain('overloaded');
    expect(button('Copy diagnostics')).toBeDefined();
  });

  it('only the last one has a button', async () => {
    await show('claude', (e) => [e.begin(1), e.end(1, failed('auth')), e.begin(2), e.did(2), e.end(2, failed('process-exited'))]);
    expect([q(`chat-next-${t}:1`), q('chat-sign-in')]).toEqual([null, null]);
    expect(q(`chat-next-${t}:2`).textContent).toBe('Continue');
    // The older one is history, and no alert.
    expect(alerts()).toEqual(['Claude Code stopped working.']);
  });

  it('a click while the first one is on its way sends nothing more, and a refusal shows', async () => {
    let answer = (_: unknown) => {};
    goOn.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await show('claude', (e) => [e.begin(1), e.end(1, failed())]);
    await click(q(`chat-next-${t}:1`));
    await click(q(`chat-next-${t}:1`));
    expect(goOn).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ok: false, code: 'notInstalled', message: 'gone' }));
    expect(contents.contentOf(t).failure).toMatchObject({ code: 'notInstalled' });
    expect((q(`chat-next-${t}:1`) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('a sign-in that is needed', () => {
  const asks: ThreadEvent = { type: 'notice', level: 'error', key: 'Zaloguj się do {provider}, aby kontynuować.', params: { provider: 'Codex' } };
  const buttons = () => document.querySelectorAll('[data-testid="chat-sign-in"]');

  it('is told once, of a start too', async () => {
    // The second one is of a "Resume" while still signed out.
    await show('codex', () => [asks, queueOf('fix it'), asks]);
    expect(buttons()).toHaveLength(1);
    expect(alerts()).toEqual(['Sign in to Codex to keep writing.']);
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await push(...events(t).begin(1));
    expect(buttons()).toHaveLength(0);
    // The row of a turn that failed for the same reason has it already.
    await mounted!.unmount();
    await show('codex', (e) => [e.begin(1), e.end(1, failed('auth')), asks]);
    expect(buttons()).toHaveLength(1);
    expect(alerts()).toEqual(['Sign in to Codex to keep writing.']);
  });

  it('opens from the row, and once it worked the message goes out by itself, once', async () => {
    await show('codex', (e) => [e.begin(1), e.end(1, failed('auth'))]);
    await click(q('chat-sign-in'));
    expect(store.getUi().modal).toMatchObject({ kind: 'auth', provider: 'codex' });
    const signIn = (signedIn: boolean, status = 'success') => act(async () => { providers = [{ id: 'codex', signedIn }]; for (const heard of all['auth:state'] ?? []) heard({ status }); });
    // The login of another provider, and one that is not over.
    await signIn(false);
    await signIn(true, 'waiting');
    expect(goOn).not.toHaveBeenCalled();
    await signIn(true);
    await signIn(true);
    expect(goOn.mock.calls).toEqual([[t, `${t}:1`, input]]);
    await act(async () => store.setUi({ modal: null }));
  });

  it('sends nothing after a sign-in from elsewhere, only offers it', async () => {
    await show('codex', (e) => [e.begin(1), e.end(1, failed('auth'))]);
    // Begun here, but given up.
    await click(q('chat-sign-in'));
    await act(async () => store.setUi({ modal: null }));
    await act(async () => { providers = [{ id: 'codex', signedIn: true }]; for (const heard of all['auth:state'] ?? []) heard({ status: 'success' }); });
    expect(goOn).not.toHaveBeenCalled();
    expect(q(`chat-next-${t}:1`).textContent).toBe('Try again');
    await click(q(`chat-next-${t}:1`));
    expect(goOn).toHaveBeenCalledTimes(1);
  });
});

describe('a limit', () => {
  const hour = 3600;
  const windows = (secs: number) => [{ kind: '5h', usedPercent: 100, resetsAt: Math.round(Date.now() / 1000) + secs }];
  const thread = (change: object) => act(async () => listeners['chat:threads']({ upserts: [{ ...threadIndex.getThread(t), ...change }], removed: [] }));
  const next = () => q(`chat-next-${t}:1`);
  const row = () => sentence(`chat-error-${t}:1`);
  afterEach(async () => { await act(async () => limits.setProviderLimits('claude', [])); usage = { providers: [] }; });

  it('says when it is over, and goes on then only when the user says so', async () => {
    await act(async () => limits.setProviderLimits('claude', windows(hour)));
    await show('claude', (e) => [e.begin(1), e.end(1, failed('limit'))]);
    expect(row()).toMatch(/^Claude Code limit until .*\d.*\.$/);
    expect(alerts()).toEqual([row()]);
    expect(q('chat-limit-resume').textContent).toMatch(/^Resume at .*\d/);
    expect([next(), q('chat-limit-switch')]).toEqual([null, null]);
    expect(await axeViolations(mounted!.container)).toEqual([]);
    expect([resumeAtReset, goOn].map((call) => call.mock.calls.length)).toEqual([0, 0]);
    await click(q('chat-limit-resume'));
    expect(resumeAtReset.mock.calls).toEqual([[t]]);
    await thread({ resumeAt: Date.now() + hour * 1000 });
    expect(row()).toMatch(/^Resumes by itself at .*\d.*\.$/);
    expect([...q(`chat-error-${t}:1`).querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Cancel', 'Details']);
    await click(q('chat-limit-cancel'));
    expect(cancelResume.mock.calls).toEqual([[t]]);
    await thread({ resumeAt: undefined });
    expect(q('chat-limit-resume')).not.toBeNull();
  });

  it('stays quiet when the backend has no timer yet, and shows a refusal', async () => {
    await act(async () => limits.setProviderLimits('claude', windows(hour)));
    await show('claude', (e) => [e.begin(1), e.end(1, failed('limit'))]);
    resumeAtReset.mockRejectedValueOnce(Object.assign(new Error('not yet'), { code: 'MC_NOT_YET' }));
    await click(q('chat-limit-resume'));
    expect(contents.contentOf(t).failure).toBeUndefined();
    expect((q('chat-limit-resume') as HTMLButtonElement).disabled).toBe(false);
    resumeAtReset.mockResolvedValueOnce({ ok: false, code: 'busy' });
    await click(q('chat-limit-resume'));
    expect(contents.contentOf(t).failure).toMatchObject({ code: 'busy' });
  });

  it('is known after a restart too, when no chat has reported it yet', async () => {
    const card = (usedPercent: number) => ({ accountId: 'claude:main', provider: 'claude' as const, status: 'ok' as const, source: 'live' as const, fetchedAt: 1, windows: [{ id: '5h' as const, usedPercent, resetsAt: Date.now() / 1000 + hour }] });
    usage = { providers: [card(100)] };
    await show('claude', (e) => [e.begin(1), e.end(1, failed('limit'))]);
    await vi.waitFor(() => expect(q('chat-limit-resume')).not.toBeNull());
    // Another chat reported only the week, which has room.
    await act(async () => limits.setProviderLimits('claude', [{ kind: '7d', usedPercent: 80, resetsAt: Date.now() / 1000 + 86_400 }]));
    expect(q('chat-limit-resume')).not.toBeNull();
    await act(async () => { heardUsage({ providers: [card(3)] }); limits.setProviderLimits('claude', []); });
    expect(q('chat-limit-resume')).toBeNull();
    expect(next().textContent).toBe('Try again');
  });

  it('can be tried again only once its time has passed, or when no time is known', async () => {
    vi.useFakeTimers();
    try {
      await act(async () => limits.setProviderLimits('claude', windows(90)));
      await show('claude', (e) => [e.begin(1), e.end(1, failed('limit'))]);
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect([q('chat-limit-resume') !== null, next()]).toEqual([true, null]);
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect(q('chat-limit-resume')).toBeNull();
      expect(row()).toBe('Usage limit reached');
      await click(next());
      expect(goOn.mock.calls).toEqual([[t, `${t}:1`, input]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers another account with room, behind the question of the switcher', async () => {
    const at = Date.now() / 1000 + hour;
    const account = (accountId: string, usedPercent: number, more: object) => ({ accountId, provider: 'codex' as const, status: 'ok' as const, source: 'live' as const, fetchedAt: Date.now(), windows: [{ id: '5h' as const, usedPercent, resetsAt: at }], ...more });
    usage = { providers: [account('codex:a', 100, { managed: true, active: true, label: 'a@x' }), account('codex:b', 5, { managed: true, label: 'b@x' })] };
    await act(async () => heardUsage(usage));
    await show('codex', (e) => [e.begin(1), e.end(1, failed('limit'))]);
    await vi.waitFor(() => expect(q('chat-limit-switch')).not.toBeNull());
    expect([...q(`chat-error-${t}:1`).querySelectorAll('button')].map((el) => el.textContent)).toEqual([expect.stringMatching(/^Resume at/), 'Switch account', 'Details']);
    await click(q('chat-limit-switch'));
    // Nothing is switched without an answer.
    await vi.waitFor(() => expect(store.getUi().dialog?.kind).toBe('confirm'));
    await act(async () => store.getUi().dialog.onChoose(null));
    // One without room is no way out.
    await act(async () => heardUsage({ providers: [usage.providers[0], account('codex:b', 100, { managed: true, label: 'b@x' })] }));
    expect(q('chat-limit-switch')).toBeNull();
  });
});

describe('a request nobody answered', () => {
  const missed = (n: number): ThreadEvent[] => [
    { type: 'approval', request: { requestId: `q${n}`, kind: 'command', summary: 'npm publish', details: { command: 'npm publish' }, options: [{ id: 'y', label: 'Yes', kind: 'allowOnce' }] } },
    { type: 'approvalDone', requestId: `q${n}`, decision: { optionId: 'n', kind: 'deny', by: 'timeout' } },
  ];

  it('says so and can be asked again, which allows nothing', async () => {
    await show('claude', (e) => [e.begin(1), missed(1), e.end(1, { status: 'completed' })]);
    expect(sentence('chat-missed')).toBe('Nobody answered, so the agent did not do it.npm publish');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    expect([...q('chat-missed').querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Ask again']);
    await click(q('chat-ask-again'));
    expect(send.mock.calls).toEqual([[t, { text: 'I did not answer in time. If you still need this, ask me again.', attachments: [] }, 'queue']]);
    expect(respond).not.toHaveBeenCalled();
    expect(goOn).not.toHaveBeenCalled();
    // The agent is asked: there is nothing more to do here.
    await push(...events(t).begin(2, 'ask'));
    expect(q('chat-ask-again')).toBeNull();
  });

  it('waits for the end of the turn, in which the agent may ask again by itself', async () => {
    await show('claude', (e) => [e.begin(1), missed(1)]);
    expect([q('chat-missed') !== null, q('chat-ask-again')]).toEqual([true, null]);
  });
});

describe('a turn that was stopped', () => {
  it('can go on, also one that the end of unimux cut off', async () => {
    await show('claude', (e) => [e.begin(1), e.did(1), e.end(1, interrupted)]);
    expect(q('chat-stopped').textContent).toBe('InterruptedContinue');
    await mounted!.unmount();
    await show('claude', (e) => [e.begin(1), e.did(1), e.end(1, interrupted), ended('crashed')]);
    expect(q('chat-cut-off').textContent).toBe('InterruptedContinue');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    await click(q(`chat-next-${t}:1`));
    expect(goOn.mock.calls).toEqual([[t, `${t}:1`, { text: 'continue', attachments: [] }]]);
    await push(...events(t).begin(2, 'continue'));
    expect(q('chat-cut-off').textContent).toBe('Interrupted');
  });
});
