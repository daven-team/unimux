// @vitest-environment jsdom
// The last line of the chat: what the agent does now.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEvents, applyPage, createThreadModel, type ThreadModel } from '../src/renderer/src/agent/threadModel';
import { liveState } from '../src/renderer/src/agent/liveState';
import { chatWire } from '../src/renderer/src/agent/wire';
import type { ApprovalRequest, ChatItem, ItemBody, ThreadEvent } from '../src/shared/chatEvents';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const turn = 't1:1';
const item = (id: string, body: ItemBody, endedAt: number | null = null, startedAt = 1000): ChatItem => ({ id, turnId: turn, startedAt, endedAt, ...body }) as ChatItem;
const command = (line: string): ItemBody => ({ kind: 'command', command: line, cwd: '', exitCode: null, outputTail: '', durationMs: null });
const started = (id: string, body: ItemBody, at?: number): ThreadEvent => ({ type: 'itemStarted', item: item(id, body, null, at) });
const ended = (id: string, body: ItemBody, endedAt = 2000): ThreadEvent => ({ type: 'itemCompleted', item: item(id, body, endedAt) });
const begin: ThreadEvent = { type: 'turnStarted', turnId: turn, origin: 'user' };
const end: ThreadEvent = { type: 'turnEnded', turnId: turn, status: { status: 'completed' }, durationMs: 5 };
const retry: ThreadEvent = { type: 'activity', activity: { kind: 'retry', attempt: 2, max: 5 } };
const compacting: ThreadEvent = { type: 'activity', activity: { kind: 'compacting' } };
const none: ThreadEvent = { type: 'activity', activity: { kind: 'none' } };
const plan: ItemBody = { kind: 'plan', steps: [{ text: 'Read', status: 'done' }, { text: 'Write the page', status: 'inProgress' }] };
const request: ThreadEvent = { type: 'approval', request: { requestId: 'q', kind: 'command', summary: '', details: null, options: [] } };
const after = (...events: ThreadEvent[]): ThreadModel => applyEvents(createThreadModel('t1'), events, { visible: true });
const kind = (...events: ThreadEvent[]) => liveState(after(...events))?.kind ?? null;

describe('what the agent does now', () => {
  it('is one thing, the most important first', () => {
    const all = [begin, ended('p', plan), started('c', command('npm test')), retry, request];
    expect(kind(...all)).toBe('waiting');
    expect(kind(...all, { type: 'approvalDone', requestId: 'q', decision: { optionId: 'a', kind: 'allowOnce', by: 'user' } })).toBe('retry');
    expect(kind(begin, started('c', command('npm test')), compacting)).toBe('compacting');
    expect(kind(begin, ended('p', plan), started('c', command('npm test')))).toBe('step');
    expect(liveState(after(begin, ended('p', plan)))).toMatchObject({ kind: 'plan', text: 'Write the page', since: 2000 });
    expect(kind(begin, started('a', { kind: 'agentMessage', text: 'H' }))).toBe('writing');
    expect(kind(begin)).toBe('thinking');
    expect(kind(begin, end)).toBeNull();
    expect(kind()).toBeNull();
  });

  it('names the newest step, and a subagent only while nothing else runs', () => {
    const sub: ItemBody = { kind: 'subagent', name: 'Rev', description: '', status: 'running' };
    expect(liveState(after(begin, started('s', sub, 10), started('c', command('npm test'), 20), started('d', command('git log'), 30)))).toMatchObject({ label: { params: { name: 'git' } }, since: 30 });
    expect(liveState(after(begin, started('c', command('npm test'), 20), started('s', sub, 30)))).toMatchObject({ label: { key: 'Uruchamia testy' } });
    expect(liveState(after(begin, started('s', sub, 10)))).toMatchObject({ label: { key: 'Czeka na subagenta: {name}' } });
    // In the background it runs on while the agent writes or thinks, and nobody waits for it.
    expect(kind(begin, started('s', sub, 10), started('a', { kind: 'agentMessage', text: 'H' }))).toBe('writing');
    expect(kind(begin, started('s', sub, 10), started('r', { kind: 'reasoning', text: 'H' }))).toBe('thinking');
    expect(kind(begin, started('s', sub, 10), ended('a', { kind: 'agentMessage', text: 'H' }))).toBe('step');
  });

  it('is what the agent does itself while a subagent in the background makes its calls', () => {
    const sub = started('s', { kind: 'subagent', name: 'Rev', description: '', status: 'running' }, 10);
    const nested = started('c', command('rg x'), 30);
    const [writes, thinks] = (['agentMessage', 'reasoning'] as const).map((kind) => started(kind, { kind, text: 'H' }, 20));
    expect(kind(begin, sub, writes, nested)).toBe('writing');
    expect(kind(begin, sub, nested, thinks)).toBe('thinking');
    expect(kind(begin, sub, nested)).toBe('step');
    // Without a subagent the call is its own.
    expect(kind(begin, writes, nested)).toBe('step');
    // The subagent began in the turn before.
    const next = 't1:2';
    const inNext = (e: ThreadEvent) => ({ ...e, item: { ...(e as { item: ChatItem }).item, turnId: next } }) as ThreadEvent;
    expect(kind(begin, sub, end, { ...begin, turnId: next } as ThreadEvent, inNext(writes), inNext(nested))).toBe('writing');
  });

  it('goes on beside an open question, which holds nobody', () => {
    const asks = (state: 'open' | 'closed', endedAt: number | null = null): ThreadEvent => ({ type: endedAt ? 'itemCompleted' : 'itemStarted', item: item('ask', { kind: 'question', questions: [{ id: '1', text: 'Which?' }], state }, endedAt) });
    expect(kind(begin, asks('open'), started('c', command('npm test')))).toBe('step');
    expect(kind(begin, asks('open'))).toBe('thinking');
    expect(kind(begin, asks('open'), request)).toBe('waiting');
    // The user closes it while the provider tries again, and the clock of the agent goes on.
    expect(kind(begin, asks('open'), retry, asks('closed', 9000))).toBe('retry');
    expect(liveState(after(begin, ended('p', plan), asks('open'), asks('closed', 9000)))).toMatchObject({ kind: 'plan', since: 2000 });
  });

  it('does not count the wait for an answer, a retry or a compaction to what goes on after it', () => {
    const page = (...events: [number, ThreadEvent][]) => liveState(applyPage(createThreadModel('t1'), { threadId: 't1', events: events.map(([at, event], seq) => ({ seq, at, event })), cursor: null, hasOlder: false }, 'tail'));
    const said: ThreadEvent = { type: 'userMessage', itemId: `${turn}:0`, text: 'go', attachments: [] };
    const answer: ThreadEvent = { type: 'approvalDone', requestId: 'q', decision: { optionId: 'a', kind: 'allowOnce', by: 'user' } };
    const test = started('c', command('npm test'), 1000);
    expect(page([500, begin], [500, said], [1000, test], [1000, request], [21_000, answer])).toMatchObject({ kind: 'step', since: 21_000 });
    // The next step began after it, and a subagent worked on meanwhile.
    expect(page([500, begin], [1000, request], [21_000, answer], [30_000, started('c', command('npm test'), 30_000)])).toMatchObject({ since: 30_000 });
    expect(page([500, begin], [1000, started('s', { kind: 'subagent', name: 'Rev', description: '', status: 'running' }, 1000)], [2000, request], [21_000, answer])).toMatchObject({ since: 1000 });
    for (const activity of [retry, compacting]) expect(page([500, begin], [500, said], [600, activity], [16_000, none])).toEqual({ kind: 'thinking', since: 16_000 });
    expect(page([500, begin], [500, said], [600, none])).toEqual({ kind: 'thinking', since: 500 });
    // Not that of the turn before.
    expect(page([500, begin], [1000, request], [21_000, answer], [22_000, end], [90_000, { ...begin, turnId: 't1:2' } as ThreadEvent])).toEqual({ kind: 'thinking', since: null });
  });

  it('counts the wait only of the step that the request held, not of one that ran meanwhile', () => {
    const ask = (id: string, kind: ApprovalRequest['kind'], line?: string): ThreadEvent => ({ type: 'approval', request: { requestId: id, kind, summary: '', details: line ? { command: line } : null, options: [] } });
    const answer = (id: string): ThreadEvent => ({ type: 'approvalDone', requestId: id, decision: { optionId: 'd', kind: 'deny', by: 'user' } });
    const page = (...events: [number, ThreadEvent][]) => ({ threadId: 't1', events: events.map(([at, event], seq) => ({ seq, at, event })), cursor: null, hasOlder: false });
    const read = (...events: [number, ThreadEvent][]) => applyPage(createThreadModel('t1'), page([500, begin], ...events), 'tail');
    const [test, push] = [started('c', command('npm test'), 1000), started('d', command('git push'), 60_000)];
    const more = (m: ThreadModel, ...events: ThreadEvent[]) => liveState(applyEvents(m, events, { visible: true }));
    const denied = read([1000, test], [60_000, push], [60_000, ask('q', 'command')], [90_000, answer('q')]);
    expect(liveState(denied)).toMatchObject({ kind: 'step', label: { params: { name: 'git' } }, since: 90_000 });
    expect(more(denied, ended('d', command('git push'), 90_100))).toMatchObject({ label: { key: 'Uruchamia testy' }, since: 1000 });
    // An update of the step and another read of the page keep it.
    expect(more(denied, push)).toMatchObject({ since: 90_000 });
    expect(liveState(applyPage(denied, page([60_000, push]), 'tail'))).toMatchObject({ since: 90_000 });
    // Both stood when the first was asked for: its command tells which one it is.
    const both = read([1000, test], [1000, started('d', command('git push'), 1000)], [1000, ask('q', 'command', 'npm test')], [21_000, answer('q')]);
    expect(liveState(both)).toMatchObject({ label: { params: { name: 'git' } }, since: 1000 });
    expect(more(both, ended('d', command('git push'), 22_000))).toMatchObject({ label: { key: 'Uruchamia testy' }, since: 21_000 });
    // A question, or the edit of a file whose step comes later, never held the command.
    for (const kind of ['question', 'fileChange'] as const) expect(liveState(read([1000, test], [2000, ask('q', kind)], [21_000, answer('q')]))).toMatchObject({ since: 1000 });
    // Neither did a compaction.
    expect(liveState(read([1000, test], [2000, compacting], [21_000, none]))).toMatchObject({ since: 1000 });
  });

  it('remembers a compaction that is over when the newest page is read again', () => {
    vi.useFakeTimers({ now: 1000 });
    try {
      const said: ThreadEvent = { type: 'userMessage', itemId: `${turn}:0`, text: 'go', attachments: [] };
      const newest = (...events: ThreadEvent[]) => ({ threadId: 't1', events: events.map((event, seq) => ({ seq, at: 500, event })), cursor: null, hasOlder: false });
      const compacted = after(begin, said, compacting);
      vi.setSystemTime(16_000);
      const over = applyEvents(compacted, [none], { visible: true });
      vi.setSystemTime(20_000);
      expect(liveState(applyPage(over, newest(begin, said), 'tail'))).toEqual({ kind: 'thinking', since: 16_000 });
      expect(liveState(applyPage({ ...over, hasNewer: true, memory: { ...(over as any).memory, nextKey: `${turn}:0` } } as ThreadModel, newest(begin, said), 'newer'))).toEqual({ kind: 'thinking', since: 16_000 });
      // The page is the first to know that it is over.
      expect(liveState(applyPage(compacted, newest(begin, said), 'tail'))).toEqual({ kind: 'thinking', since: 20_000 });
      // Another turn has a clock of its own.
      expect(liveState(applyPage(over, newest({ ...begin, turnId: 't1:2' } as ThreadEvent, { ...said, itemId: 't1:2:0' } as ThreadEvent), 'tail'))).toEqual({ kind: 'thinking', since: 500 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('forgets a retry with the next item, with the end of the turn and when the provider goes on', () => {
    expect(kind(begin, retry, none)).toBe('thinking');
    expect(kind(begin, retry, started('c', command('ls -la')))).toBe('step');
    expect(after(begin, retry, end).activity).toBeNull();
    expect(after(begin, compacting, { type: 'sessionEnded', reason: 'crashed' }).activity).toBeNull();
  });

  it('is told by the newest page, whatever was held before', () => {
    const page = (events: ThreadEvent[]) => ({ threadId: 't1', events: events.map((event, seq) => ({ seq, at: 7000, event })), cursor: null, hasOlder: false });
    const m = applyPage(createThreadModel('t1'), page([begin, compacting]), 'tail');
    expect(m.activity).toEqual({ kind: 'compacting', at: 7000 });
    expect(applyPage(m, page([begin]), 'tail').activity).toBeNull();
  });
});

const src = '../src/renderer/src/';
let h: any; let LiveLine: any; let useAgentUi: any; let setAppMode: any; let index: any; let folds: any;
let mounted: Mounted;
let seq = 0;
let nextThread = 0;
let thread = '';
const q = (id: string) => mounted.container.querySelector(`[data-testid="${id}"]`);
const text = () => q('chat-live-text')?.textContent;
const said = () => mounted.container.querySelector('[role="status"]')!.textContent;
const stream = (...events: ThreadEvent[]) => act(async () => {
  chatWire().push({ seq: ++seq, threads: [{ threadId: thread, events }] });
  await vi.advanceTimersByTimeAsync(20);
});
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('the live line', () => {
  beforeAll(async () => {
    Object.assign(window, { mc: { platform: 'win32', on: () => () => {}, applyStateEdit: () => new Promise(() => {}), chat: { visible: vi.fn(), read: async () => ({ ok: true, page: { threadId: thread, events: [], cursor: null, hasOlder: false } }) } } });
    h = (await import('react')).createElement;
    ({ LiveLine } = await import(/* @vite-ignore */ `${src}agent/LiveLine`));
    ({ useAgentUi } = await import(/* @vite-ignore */ `${src}agent/agentUi`));
    index = await import(/* @vite-ignore */ `${src}agent/threadIndex`);
    folds = await import(/* @vite-ignore */ `${src}agent/turnFolds`);
    ({ setAppMode } = await import(/* @vite-ignore */ `${src}shell/appModeActions`));
    await import(/* @vite-ignore */ `${src}agent/mainHost`);
  });
  beforeEach(async () => {
    // Whether its face is in sight is told by the browser alone (face-moves.test.ts).
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    thread = `live${++nextThread}`;
    vi.useFakeTimers({ now: 1_000_000 });
    setAppMode('agent');
    useAgentUi.setState({ visibleThreadId: thread });
    await chatWire().setVisible(thread);
    index.noteThread({ id: thread, agentRef: 'builtin:claude', projectId: 'p', cwd: '', title: '', provider: 'claude', status: 'idle', createdAt: 1, updatedAt: 1, archived: false, unread: 0, needsYou: false });
    mounted = await mount(h(LiveLine, { threadId: thread, turnId: null, isOpen: false }));
  });
  afterEach(async () => {
    await mounted.unmount();
    vi.useRealTimers();
  });

  it('calls a compaction what its button calls it', async () => {
    await stream(begin, compacting);
    await wait(1000);
    expect(text()).toBe('Compacting the conversation');
  });

  it('comes after a moment, keeps its height until then, and goes with the turn', async () => {
    expect(q('chat-live')).toBeNull();
    await stream(begin);
    expect(q('chat-live')).not.toBeNull();
    // The face is there at once, the one that may move.
    expect(q('chat-live')!.querySelector('.agent-avatar--live')!.getAttribute('data-mood')).toBe('working');
    expect(mounted.container.querySelector('.ui-spinner')).toBeNull();
    await wait(600);
    expect(text()).toBeUndefined();
    await wait(100);
    expect(text()).toBe('Thinking');
    expect(await vi.waitFor(() => axeViolations(mounted.container))).toEqual([]);
    await stream(end);
    expect(q('chat-live')).toBeNull();
  });

  it('does not blink with short steps, and still goes on when all are short', async () => {
    await stream(begin);
    await wait(700);
    await stream(started('a', command('git status')));
    await wait(300);
    await stream(ended('a', command('git status')));
    await wait(1000);
    expect(text()).toBe('Thinking');
    const seen = new Set<string | undefined>();
    for (let i = 0; i < 12; i++) {
      await stream(started(`b${i}`, command(`tool${i} x`)));
      await wait(400);
      await stream(ended(`b${i}`, command(`tool${i} x`)));
      seen.add(text());
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('has a clock from the fifth second on, whose timer stops while nobody sees it', async () => {
    await stream(begin, started('c', command('npm test'), 1_000_000));
    await wait(4000);
    expect([text(), q('chat-live-clock')]).toEqual(['Running tests', null]);
    await wait(2000);
    expect(q('chat-live-clock')!.textContent).toBe('6 s');
    await act(async () => { useAgentUi.setState({ visibleThreadId: 'another' }); });
    expect(vi.getTimerCount()).toBe(0);
    await wait(60_000);
    expect(q('chat-live-clock')!.textContent).toBe('6 s');
    await act(async () => { useAgentUi.setState({ visibleThreadId: thread }); });
    expect(q('chat-live-clock')!.textContent).toMatch(/^1 min/);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('tells of a retry with the time that is left, and a screen reader only of another kind of work', async () => {
    await stream(begin, started('a', command('git status'), 1_000_000));
    await wait(700);
    expect(said()).toBe('Running git');
    await stream(ended('a', command('git status')), started('b', command('npm test'), 1_000_000));
    await wait(700);
    // Nor does it find the step that is over.
    expect([text(), said()]).toEqual(['Running tests', '']);
    await stream({ type: 'activity', activity: { kind: 'retry', attempt: 2, max: 5, nextAt: Date.now() + 10_000 } });
    await wait(700);
    expect(text()).toBe('The request failed, trying again (2 of 5)');
    expect(said()).toBe(text());
    expect(q('chat-live-clock')!.textContent).toMatch(/^in \d s$/);
    expect(q('chat-live')!.getAttribute('aria-live')).toBe('off');
  });

  it('moves while the agent works, without a word for a screen reader, and stands still while it waits', async () => {
    const dots = () => q('chat-live-dots');
    await stream(begin);
    await wait(700);
    expect([text(), dots()!.children.length, dots()!.getAttribute('aria-hidden'), dots()!.textContent]).toEqual(['Thinking', 3, 'true', '']);
    // The same dots go on behind the next words: they do not begin anew.
    const before = dots();
    await stream(started('a', { kind: 'agentMessage', text: 'H' }));
    await wait(1500);
    expect([text(), dots() === before]).toEqual(['Writing the answer', true]);
    await stream(request);
    await wait(700);
    expect([text(), dots()]).toEqual(['Needs approval', null]);
  });

  it('is the handle of the steps, named by what the agent does now', async () => {
    await stream(begin, started('a', command('git status'), 1_000_000));
    await wait(700);
    expect(q('chat-live-toggle')).toBeNull();
    const Handle = () => h(LiveLine, { threadId: thread, turnId: turn, isOpen: folds.useFolding().chosen.get(turn) === 'open' });
    await mounted.rerender(h(Handle));
    await wait(700);
    const toggle = () => q('chat-live-toggle') as HTMLButtonElement;
    const name = () => toggle().getAttribute('aria-labelledby')!.split(' ').map((id) => document.getElementById(id)!.textContent).join(' ');
    expect([name(), toggle().title, toggle().getAttribute('aria-expanded')]).toEqual(['Running git Steps', 'Show steps', 'false']);
    await stream(started('b', command('npm test'), 1_000_000));
    await wait(6000);
    // The clock is beside the name: it would be read with every second.
    expect([name(), document.getElementById(toggle().getAttribute('aria-describedby')!)!.textContent]).toEqual(['Running tests Steps', '7 s']);
    expect(await vi.waitFor(() => axeViolations(mounted.container))).toEqual([]);
    await act(async () => { toggle().click(); });
    expect([toggle().title, toggle().getAttribute('aria-expanded')]).toEqual(['Hide steps', 'true']);
    await act(async () => { toggle().click(); });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('says for what it waits, with a face that waits too', async () => {
    const asks = (kind: 'command' | 'question', id: string): ThreadEvent => ({ type: 'approval', request: { requestId: id, kind, summary: '', details: null, options: [] } });
    await stream(begin, asks('command', 'q1'));
    await wait(700);
    expect(text()).toBe('Needs approval');
    expect(q('chat-live')!.querySelector('.agent-avatar')!.getAttribute('data-mood')).toBe('waiting');
    await stream({ type: 'approvalDone', requestId: 'q1', decision: { optionId: 'a', kind: 'allowOnce', by: 'user' } }, asks('question', 'q2'));
    await wait(700);
    expect(text()).toBe('Has a question');
  });

  it('says that the agent wakes up while its session starts', async () => {
    const { getThread } = index;
    const waking = `${thread}w`;
    index.noteThread({ ...getThread(thread), id: waking, status: 'starting' });
    await mounted.unmount();
    mounted = await mount(h(LiveLine, { threadId: waking, turnId: null, isOpen: false }));
    await wait(700);
    expect([text(), q('chat-live-clock')]).toEqual(['Waking up', null]);
  });
});
