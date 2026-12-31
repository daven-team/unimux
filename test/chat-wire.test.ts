import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatThread, PersistedEvent, ThreadPage, ThreadsChange } from '../src/shared/chat';
import type { ThreadEvent } from '../src/shared/chatEvents';
import { rowsOf } from '../src/renderer/src/agent/threadModel';
import { createWireDispatcher, type WireDeps } from '../src/renderer/src/agent/wire';

const frames: Array<() => void> = [];
const deps = (page?: ThreadPage) => ({
  raf: (cb: () => void) => { frames.push(cb); return frames.length; },
  read: vi.fn<WireDeps['read']>(async () => (page ? { ok: true, page } : { ok: false, code: 'failed' })),
  visible: vi.fn<WireDeps['visible']>(),
});
const delta = (seq: number, text: string) => ({ seq, threads: [{ threadId: 't1', events: [{ type: 'textDelta' as const, itemId: 'a1', text }] }] });
const drawFrames = () => { for (const f of frames.splice(0)) f(); };

const message = (id: string, text: string, endedAt: number | null = 2) => ({ id, turnId: 't1:1', startedAt: 1, endedAt, kind: 'agentMessage' as const, text });
const started = (id: string, text: string): ThreadEvent => ({ type: 'itemStarted', item: message(id, text, null) });
const done = (id: string, text = id): ThreadEvent => ({ type: 'itemCompleted', item: message(id, text) });
const usage = (output: number): ThreadEvent => ({
  type: 'usage', turnId: 't1:1', model: 'm', reportedCostUsd: null, source: 'result',
  tokens: { inputUncached: null, inputCached: null, cacheWrite5m: null, cacheWrite1h: null, output, reasoning: null },
});
const ended: ThreadEvent = { type: 'turnEnded', turnId: 't1:1', status: { status: 'completed' }, durationMs: 5 };
const batch = (seq: number, ...events: ThreadEvent[]) => ({ seq, threads: [{ threadId: 't1', events }] });

const persisted = (firstSeq: number, events: ThreadEvent[]): PersistedEvent[] => events.map((event, i) => ({ seq: firstSeq + i, at: 1, event }));
const pageOf = (firstSeq: number, events: ThreadEvent[], more: Partial<ThreadPage> = {}): ThreadPage =>
  ({ threadId: 't1', events: persisted(firstSeq, events), cursor: null, hasOlder: false, wireSeq: 0, ...more });
const messages = (prefix: string, count: number): ThreadEvent[] => Array.from({ length: count }, (_, i) => done(`${prefix}${i}`));

describe('chat wire', () => {
  it('applies every batch of a frame once and notifies each store once', async () => {
    frames.length = 0;
    const d = createWireDispatcher(deps({ threadId: 't1', events: [{ seq: 1, at: 1, event: { type: 'itemStarted', item: { id: 'a1', turnId: 't1:1', startedAt: 1, endedAt: null, kind: 'agentMessage', text: '' } } }], cursor: null, hasOlder: false, wireSeq: 0 }));
    await d.setVisible('t1');
    const seen = vi.fn();
    d.store('t1').subscribe(seen);
    for (let i = 1; i <= 10; i++) d.push(delta(i, 'x'));
    expect(frames).toHaveLength(1);
    frames[0]();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(d.store('t1').get().entries.get('a1')).toMatchObject({ item: { text: 'xxxxxxxxxx' } });
  });

  it('skips batches the page already holds', async () => {
    frames.length = 0;
    const page: ThreadPage = { threadId: 't1', events: [{ seq: 1, at: 1, event: { type: 'itemStarted', item: { id: 'a1', turnId: 't1:1', startedAt: 1, endedAt: null, kind: 'agentMessage', text: 'AB' } } }], cursor: null, hasOlder: false, wireSeq: 5 };
    const d = createWireDispatcher(deps(page));
    d.push(delta(4, 'A'));
    d.push(delta(5, 'B'));
    const shown = d.setVisible('t1');
    d.push(delta(6, 'C'));
    await shown;
    frames.forEach((f) => f());
    expect(d.store('t1').get().entries.get('a1')).toMatchObject({ item: { text: 'ABC' } });
  });

  it('takes a deleted message away, also from a page that was read before', async () => {
    frames.length = 0;
    const d = createWireDispatcher(deps(pageOf(1, [done('a1'), done('a2'), done('a3')], { cursor: 'c', hasOlder: true })));
    d.forget('t1', 'a9');
    await d.setVisible('t1');
    const seen = vi.fn();
    d.store('t1').subscribe(seen);
    d.forget('t1', 'a1');
    expect(d.store('t1').get().order).toEqual(['a2', 'a3']);
    expect(d.store('t1').get().entries.has('a1')).toBe(false);
    expect(seen).toHaveBeenCalledTimes(1);
    // The page that was asked for before the deletion still has it, and the way to the older ones is known.
    expect(d.store('t1').get().cursor).toBe('c');
    await d.loadOlder('t1');
    expect(d.store('t1').get().order).toEqual(['a2', 'a3']);
  });

  it('tells the most items a thread ever held', async () => {
    frames.length = 0;
    const d = createWireDispatcher(deps(pageOf(1, [])));
    expect(d.stats()).toEqual({ heldItemsMax: 0 });
    await d.setVisible('t1');
    d.push(batch(1, ...messages('a', 20)));
    drawFrames();
    expect(d.stats()).toEqual({ heldItemsMax: 20 });
    d.push(batch(2, ...messages('b', 400)));
    drawFrames();
    expect(d.stats()).toEqual({ heldItemsMax: 300 });
    await d.setVisible('t2');
    d.push({ seq: 3, threads: [{ threadId: 't2', events: messages('c', 5) }] });
    drawFrames();
    expect(d.stats()).toEqual({ heldItemsMax: 300 });
  });

  it('passes every event on as it arrives, before any frame', () => {
    frames.length = 0;
    const d = createWireDispatcher(deps());
    const heard = vi.fn();
    const off = d.onEvents(heard);
    d.push(batch(1, ended));
    d.push(batch(2, usage(1)));
    expect(heard.mock.calls).toEqual([['t1', [ended]], ['t1', [usage(1)]]]);
    expect(frames).toHaveLength(1);
    off();
    d.push(batch(3, ended));
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('tells Rust which thread is on screen', async () => {
    const dd = deps();
    const d = createWireDispatcher(dd);
    await d.setVisible('t2');
    await d.setVisible(null);
    expect(dd.visible.mock.calls).toEqual([['t2'], [null]]);
  });

  it('keeps what frames bring during the read until the page is there', async () => {
    frames.length = 0;
    let answer!: (page: ThreadPage) => void;
    const dd = deps();
    dd.read.mockReturnValue(new Promise((resolve) => { answer = (page) => resolve({ ok: true, page }); }));
    const d = createWireDispatcher(dd);
    const shown = d.setVisible('t1');
    for (const [seq, text] of [[5, 'B'], [6, 'C'], [7, 'D']] as const) {
      d.push(delta(seq, text));
      drawFrames();
    }
    answer(pageOf(1, [started('a1', 'AB')], { wireSeq: 5 }));
    await shown;
    expect(d.store('t1').get().entries.get('a1')).toMatchObject({ streaming: true, item: { text: 'ABCD' } });
  });

  it('shows a thread again at once and takes its text so far from the stream', async () => {
    frames.length = 0;
    const dd = deps(pageOf(1, [started('a1', 'AB')]));
    const d = createWireDispatcher(dd);
    await d.setVisible('t1');
    await d.setVisible(null);
    await d.setVisible('t1');
    expect(dd.read).toHaveBeenCalledTimes(1);
    d.push(batch(1, started('a1', 'ABCD')));
    d.push(delta(2, 'E'));
    drawFrames();
    expect(d.store('t1').get().entries.get('a1')).toMatchObject({ streaming: true, item: { text: 'ABCDE' } });
  });

  it('reads a thread again when it lost text in the background', async () => {
    frames.length = 0;
    const dd = deps(pageOf(1, [started('a1', 'A')]));
    const d = createWireDispatcher(dd);
    await d.setVisible('t1');
    d.push(delta(1, 'B'));
    await d.setVisible(null);
    drawFrames();
    expect(d.store('t1').get().stale).toBe(true);
    dd.read.mockResolvedValue({ ok: true, page: pageOf(1, [started('a1', 'ABC')], { wireSeq: 2 }) });
    await d.setVisible('t1');
    expect(d.store('t1').get()).toMatchObject({ stale: false });
    expect(d.store('t1').get().entries.get('a1')).toMatchObject({ item: { text: 'ABC' } });
  });

  it('holds the thread on screen and the three shown before it', async () => {
    const d = createWireDispatcher(deps(pageOf(1, [done('a1')])));
    const held = () => ['t1', 't2', 't3', 't4', 't5'].filter((id) => d.store(id).get().order.length > 0);
    for (const id of ['t1', 't2', 't3', 't4']) await d.setVisible(id);
    expect(held()).toEqual(['t1', 't2', 't3', 't4']);
    await d.setVisible('t1');
    const leave = d.store('t2').subscribe(() => {});
    await d.setVisible('t5');
    expect(held()).toEqual(['t1', 't2', 't3', 't4', 't5']); // t2 is still drawn somewhere
    leave();
    expect(held()).toEqual(['t1', 't3', 't4', 't5']);
    await d.setVisible(null);
    expect(held()).toEqual(['t1', 't4', 't5']);
  });

  it('tries a read that failed again', async () => {
    const dd = deps();
    dd.read.mockRejectedValueOnce(new Error('gone'));
    const d = createWireDispatcher(dd);
    const heard = vi.fn();
    d.store('t1').subscribe(heard);
    await d.setVisible('t1');
    expect(heard).toHaveBeenCalledTimes(1);
    expect(d.store('t1').get().readFailure).toEqual({ code: 'failed', message: 'Error: gone' });
    dd.read.mockResolvedValue({ ok: true, page: pageOf(1, [done('a1')]) });
    await d.setVisible('t1');
    expect(d.store('t1').get()).toMatchObject({ order: ['a1'], readFailure: null });
    expect(dd.visible.mock.calls).toEqual([['t1']]);
  });

  it('keeps the older messages the user reads until the end of the thread is back in view', async () => {
    frames.length = 0;
    const dd = deps(pageOf(1000, messages('n', 200), { cursor: 'f:3', hasOlder: true }));
    const d = createWireDispatcher(dd);
    await d.setVisible('t1');
    // The first older page holds nothing to show, so the next one is read at once.
    dd.read.mockResolvedValueOnce({ ok: true, page: pageOf(990, [{ type: 'titleChanged', title: 'x', source: 'user' }], { cursor: 'f:2', hasOlder: true }) });
    dd.read.mockResolvedValueOnce({ ok: true, page: pageOf(700, messages('o', 200), { cursor: 'f:1', hasOlder: true }) });
    await Promise.all([d.loadOlder('t1'), d.loadOlder('t1')]);
    expect(dd.read.mock.calls).toEqual([['t1', null], ['t1', 'f:3'], ['t1', 'f:2']]);
    d.push(batch(1, done('new')));
    drawFrames();
    expect(d.store('t1').get().order).toHaveLength(401);
    d.trimToTail('t1');
    const { order } = d.store('t1').get();
    expect([order.length, order[299]]).toEqual([300, 'new']);
  });

  it('joins the newest page to the read messages and counts late batches once', async () => {
    frames.length = 0;
    const dd = deps(pageOf(3000, [{ type: 'turnStarted', turnId: 't1:1', origin: 'user' }, ...messages('n', 198), started('live', 'A')], { cursor: 'f:9', hasOlder: true }));
    const d = createWireDispatcher(dd);
    await d.setVisible('t1');
    for (let p = 8; p >= 5; p--) {
      dd.read.mockResolvedValueOnce({ ok: true, page: pageOf(p * 300, messages(`p${p}-`, 200), { cursor: `f:${p}`, hasOlder: true }) });
      await d.loadOlder('t1');
    }
    expect(d.store('t1').get()).toMatchObject({ hasNewer: true });
    expect(d.store('t1').get().entries.has('live')).toBe(false);

    d.push(batch(1, usage(10)));
    drawFrames();
    const newest = [...messages('n', 198), done('live', 'AB'), usage(10), usage(5), ended, started('next', 'X')];
    dd.read.mockResolvedValueOnce({ ok: true, page: pageOf(3001, newest, { cursor: 'f:9', hasOlder: true, wireSeq: 3 }) });
    await d.loadNewer('t1');
    d.push(batch(2, done('live', 'AB'), usage(5)));
    d.push(batch(3, ended, started('next', ''), { type: 'textDelta', itemId: 'next', text: 'X' }));
    d.push(batch(4, { type: 'textDelta', itemId: 'next', text: 'Y' }));
    drawFrames();

    const m = d.store('t1').get();
    expect(m).toMatchObject({ hasNewer: false });
    expect(m.order.slice(-3)).toEqual(['live', 'turn:t1:1', 'next']);
    expect(m.entries.get('live')).toMatchObject({ streaming: false, item: { text: 'AB' } });
    expect(m.entries.get('turn:t1:1')).toMatchObject({ usage: { tokens: { output: 15 } } });
    // The end of the turn has no row.
    expect(rowsOf(m)).toHaveLength(m.order.length - 1);
  });
});

describe('thread index', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  const thread = (id: string, updatedAt: number, more: Partial<ChatThread> = {}): ChatThread => ({
    id, updatedAt, agentRef: 'builtin:claude', projectId: 'p1', cwd: 'C:/p', title: id, titleSource: 'auto', provider: 'claude', model: null,
    permission: 'ask', status: 'idle', createdAt: 1, archived: false, unread: 0, needsYou: false, ...more,
  });

  it('lists the threads and follows their changes', async () => {
    let emit!: (change: ThreadsChange) => void;
    let answer!: (threads: ChatThread[]) => void;
    const list = vi.fn(() => new Promise<ChatThread[]>((resolve) => { answer = resolve; }));
    vi.stubGlobal('window', { mc: { chat: { list }, on: (_: string, cb: typeof emit) => { emit = cb; return () => {}; } } });
    const { getThread, initThreadIndex, listThreads, whenThread } = await import('../src/renderer/src/agent/threadIndex');
    const ready = initThreadIndex();
    // Changes during the read win over its answer.
    emit({ upserts: [thread('a', 5, { title: 'newer' })], removed: ['gone'] });
    answer([thread('a', 1), thread('gone', 2), thread('b', 3, { projectId: 'p2' }), thread('old', 9, { archived: true })]);
    await ready;
    await initThreadIndex();
    expect(list.mock.calls).toEqual([[{ includeArchived: true }]]);
    expect(listThreads().map((t) => t.id)).toEqual(['a', 'b']);
    expect(listThreads({ includeArchived: true }).map((t) => t.id)).toEqual(['old', 'a', 'b']);
    expect(getThread('a')?.title).toBe('newer');

    const p2 = listThreads({ projectId: 'p2' });
    emit({ upserts: [thread('a', 6)], removed: [] });
    expect(listThreads({ projectId: 'p2' })).toBe(p2);
    emit({ upserts: [], removed: ['b'] });
    expect(listThreads({ projectId: 'p2' })).toEqual([]);

    // A wait with an end listens no longer than that.
    const looks = vi.fn(() => false);
    await whenThread('a', looks, 5);
    const { length } = looks.mock.calls;
    emit({ upserts: [thread('a', 7)], removed: [] });
    expect([length > 0, looks.mock.calls.length]).toEqual([true, length]);
    const heard = vi.fn((t: ChatThread | undefined) => t?.title === 'x');
    const wait = whenThread('a', heard, 5000);
    emit({ upserts: [thread('a', 8, { title: 'x' })], removed: [] });
    await wait;
    emit({ upserts: [thread('a', 9)], removed: [] });
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
