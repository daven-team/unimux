// @vitest-environment jsdom
// The steps of a finished turn as one row.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyEvents, applyPage, createThreadModel, rowsOf, type Entry, type Folding, type FoldState } from '../src/renderer/src/agent/threadModel';
import { anchorAt, appendedRows, findRow, foldedTurns, placeIn, rowsInView } from '../src/renderer/src/agent/scrollFollow';
import { estimateRowHeight } from '../src/renderer/src/agent/rowHeights';
import type { ChatMedia } from '../src/shared/chatMedia';
import type { ItemBody, ThreadEvent, TurnStatus } from '../src/shared/chatEvents';
import { axeViolations, mount, type Mounted } from './helpers/dom';

const bodies = {
  r: { kind: 'reasoning', text: 'x' },
  k: { kind: 'toolCall', server: null, name: 'Read', inputSummary: '', resultSummary: null, isError: true },
  w: { kind: 'webSearch', query: 'q', results: null },
  c: { kind: 'command', command: 'npm test', cwd: '', exitCode: 1, outputTail: '', durationMs: 1 },
  f: { kind: 'fileChange', changes: [] },
  a: { kind: 'agentMessage', text: 'hi' },
  p: { kind: 'plan', steps: [] },
  m: { kind: 'media', items: [] },
  s: { kind: 'subagent', name: 'Rev', description: '', status: 'done' },
  S: { kind: 'subagent', name: 'Rev', description: '', status: 'running' },
} satisfies Record<string, ItemBody>;
/** Events by the letters of their items; the turn is `t1:<n>`. */
const items = (n: number, letters: string, more: object = {}): ThreadEvent[] =>
  [...letters].map((x, i) => ({ type: 'itemCompleted', item: { id: `${x}${n}${i}`, turnId: `t1:${n}`, startedAt: 1, endedAt: 2, ...bodies[x as keyof typeof bodies], ...more } }) as ThreadEvent);
const user = (n: number): ThreadEvent => ({ type: 'userMessage', itemId: `t1:${n}:0`, text: 'hi', attachments: [] });
const end = (n: number, status: TurnStatus['status'] = 'completed'): ThreadEvent =>
  ({ type: 'turnEnded', turnId: `t1:${n}`, status: (status === 'failed' ? { status, kind: 'provider', message: 'x' } : { status }) as TurnStatus, durationMs: 120_000 });
const asked = (id: string, kind: 'command' | 'question'): ThreadEvent[] => [
  { type: 'approval', request: { requestId: id, kind, summary: '', details: null, options: [] } },
  { type: 'approvalDone', requestId: id, decision: { optionId: 'a', kind: 'allowOnce', by: 'user' } },
];
const folding = (chosen: Record<string, FoldState> = {}, isOpenByDefault = false): Folding => ({ isOpenByDefault, chosen: new Map(Object.entries(chosen)) });
const model = (...events: ThreadEvent[]) => applyEvents(createThreadModel('t1'), events, { visible: true });
const kinds = (events: ThreadEvent[], fold: Folding | undefined = folding()) => rowsOf(model(...events), fold).map((r) => r.kind).join(' ');

describe('the fold of a finished turn', () => {
  it('is one row for all kinds of steps, and the answer stays', () => {
    expect(kinds([user(1), ...items(1, 'rkwcfsa'), end(1)])).toBe('user work assistant turnFooter');
    const [, work] = rowsOf(model(user(1), ...items(1, 'rka'), end(1)), folding());
    expect(work).toMatchObject({ key: 'work:t1:1', entryIds: ['r10', 'k11', 'turn:t1:1'], isReply: true, work: { turnId: 't1:1', isOpen: false } });
  });
  it('waits for the end of the turn', () => {
    expect(kinds([user(1), ...items(1, 'rca')])).toBe('user steps command assistant');
  });
  it('leaves pictures, plans, words between the steps and a running subagent in sight', () => {
    expect(kinds([user(1), ...items(1, 'cmcpcacSa'), end(1)])).toBe('user work media plan assistant subagent assistant turnFooter');
  });
  it('takes the answered requests between the steps along, never a question', () => {
    expect(kinds([user(1), ...asked('q1', 'command'), ...items(1, 'c'), ...asked('q2', 'command'), ...asked('q3', 'question'), ...items(1, 'a'), end(1)])).toBe('user work question assistant turnFooter');
    expect(kinds([user(1), ...asked('q1', 'command'), ...items(1, 'a'), end(1)])).toBe('user approval assistant turnFooter');
  });
  it.each(['failed', 'interrupted'] as const)('leaves a turn that %s open while it is the last one', (status) => {
    const turn = [user(1), ...items(1, 'c'), end(1, status)];
    const error = status === 'failed' ? ' error' : '';
    expect(kinds(turn)).toBe(`user command turnFooter${error}`);
    expect(kinds([...turn, { type: 'notice', level: 'info', key: 'x', params: {} }])).toBe(`user command turnFooter${error} notice`);
    expect(kinds([...turn, user(2)])).toBe(`user work turnFooter${error} user`);
  });
  it('leaves such a turn open when only something of its own comes after its end: an open question, late pictures', () => {
    const failed = [user(1), ...items(1, 'ca'), end(1, 'failed')];
    const ask: ThreadEvent = { type: 'itemStarted', item: { id: 'ask', turnId: 't1:1', startedAt: 3, endedAt: null, kind: 'question', questions: [{ id: '1', text: 'Which?' }], state: 'open' } };
    expect(kinds([...failed, ask])).toBe('user command assistant turnFooter error question');
    expect(kinds([...failed, ...items(1, 'm')])).toBe('user command assistant turnFooter error media');
    expect(kinds([...failed, ask, user(2)])).toBe('user work assistant turnFooter error question user');
  });
  it('never takes a question along that stays open, nor its pictures', () => {
    const ask: ThreadEvent = { type: 'itemStarted', item: { id: 'ask', turnId: 't1:1', startedAt: 3, endedAt: null, kind: 'question', questions: [{ id: '1', text: 'Which?' }], state: 'open' } };
    expect(kinds([user(1), ...items(1, 'cm'), ask, ...items(1, 'ca'), end(1)])).toBe('user work media question assistant turnFooter');
  });
  it('shows the steps in their places while it is open, a group of them opened too when the user asked for it', () => {
    const events = [user(1), ...items(1, 'rcar'), end(1)];
    for (const fold of [folding({ 't1:1': 'open' }), folding({ 't1:1': 'kept' }), folding({}, true)]) expect(kinds(events, fold)).toBe('user work steps command assistant steps turnFooter');
    expect(kinds(events, folding({ 't1:1': 'folded' }, true))).toBe('user work assistant turnFooter');
    const opened = (fold: Folding) => rowsOf(model(...events), fold).filter((r) => r.kind === 'steps').map((r) => !!r.isUnfolded);
    expect(opened(folding({ 't1:1': 'open' }))).toEqual([true, true]);
    expect(opened(folding({ 't1:1': 'kept' }))).toEqual([false, false]);
  });
  it('is made anew for another choice and for another event, and kept otherwise', () => {
    const m = model(user(1), ...items(1, 'ca'), end(1));
    const closed = folding();
    const work = (at = m, fold = closed) => rowsOf(at, fold).find((r) => r.kind === 'work')!;
    expect(rowsOf(m, closed)).toBe(rowsOf(m, closed));
    expect(work(m, folding({ 't1:1': 'open' })).version).not.toBe(work().version);
    const usage: ThreadEvent = { type: 'usage', turnId: 't1:1', model: 'x', tokens: {} as never, reportedCostUsd: null, source: 'reported' as never };
    expect(work(applyEvents(m, [usage], { visible: true })).version).not.toBe(work().version);
  });
  it('comes in front of the steps an older page brings', () => {
    const page = (events: ThreadEvent[], from: number, cursor: string | null) => ({ threadId: 't1', events: events.map((event, i) => ({ seq: from + i, at: 1, event })), cursor, hasOlder: cursor !== null });
    const all = [user(1), ...items(1, 'rcca'), end(1)];
    const newest = applyPage(createThreadModel('t1'), page(all.slice(3), 3, 'c'), 'tail');
    expect(rowsOf(newest, folding()).map((r) => r.kind)).toEqual(['work', 'assistant', 'turnFooter']);
    const whole = applyPage(newest, page(all.slice(0, 3), 0, null), 'older');
    expect(rowsOf(whole, folding()).map((r) => r.kind)).toEqual(['user', 'work', 'assistant', 'turnFooter']);
  });
  it('stays one row when more is loaded than is kept while the user reads older messages', () => {
    const many = (n: number, count: number, letter: string) => items(n, letter.repeat(count));
    const pageOf = (events: ThreadEvent[], from: number, to: number) => ({ threadId: 't1', events: events.slice(from, to).map((event, i) => ({ seq: from + i, at: 1, event })), cursor: from > 0 ? `c${from}` : null, hasOlder: from > 0 });
    const upTo = (events: ThreadEvent[]) => {
      let from = Math.max(0, events.length - 100);
      let m = applyPage(createThreadModel('t1'), pageOf(events, from, events.length), 'tail');
      while (from > 0) m = applyPage(m, pageOf(events, from = Math.max(0, from - 100), from + 100), 'older');
      return m;
    };
    const shown = (m: ReturnType<typeof upTo>) => rowsOf(m, folding()).map((r) => r.key);
    const long = [user(1), ...items(1, 'a'), end(1), user(2), ...many(2, 1500, 'c'), ...items(2, 'a'), end(2), user(3), ...items(3, 'a'), end(3)];
    const whole = upTo(long);
    expect(whole.hasNewer).toBe(false);
    expect(shown(whole)).toEqual(['t1:1:0', 'a10', 'turn:t1:1', 't1:2:0', 'work:t1:2', 'a20', 'turn:t1:2', 't1:3:0', 'a30', 'turn:t1:3']);
    // The messages reach the limit within a turn: it goes with all of it or stays with its end.
    const cut = upTo([user(1), ...many(1, 890, 'a'), end(1), user(2), ...many(2, 50, 'c'), ...many(2, 20, 'a'), end(2), user(3), ...items(3, 'a'), end(3)]);
    expect(cut.hasNewer).toBe(true);
    expect(cut.order.at(-1)).toBe('turn:t1:2');
    expect(shown(cut).filter((key) => /^(c|work)/.test(key))).toEqual(['work:t1:2']);
    // Back at the newest page the long turn does not push out what stands above it.
    const back = upTo([user(1), ...many(1, 890, 'a'), end(1), user(2), ...many(2, 1200, 'c'), ...many(2, 20, 'a'), end(2), user(3), ...items(3, 'a'), end(3)]);
    const newest = applyPage(back, { threadId: 't1', events: [user(3), ...items(3, 'a'), end(3)].map((event, i) => ({ seq: 5000 + i, at: 1, event })), cursor: 'c', hasOlder: true }, 'newer');
    expect(newest.hasNewer).toBe(false);
    expect(shown(newest)).toHaveLength(901);
  });
  it('counts pictures of folded steps to the height of the row, and of open ones to theirs', () => {
    const media = [{ id: 'p', name: 'p.png', mime: 'image/png', size: 1, sha256: '', kind: 'image', origin: 'toolResult', width: 9, height: 9 }] as ChatMedia[];
    const m = model(user(1), ...items(1, 'k', { media }), end(1));
    const [, closed] = rowsOf(m, folding());
    expect(estimateRowHeight(closed, 800)).toBeGreaterThan(estimateRowHeight({ kind: 'work' }, 800));
    const [, open, steps] = rowsOf(m, folding({ 't1:1': 'open' }));
    expect([open.media, steps.media]).toEqual([undefined, media]);
  });
});

describe('a subagent that runs on after its turn', () => {
  const sub = (n: number, isDone: boolean, more = {}): ThreadEvent =>
    ({ type: isDone ? 'itemCompleted' : 'itemStarted', item: { id: 'sub', turnId: `t1:${n}`, startedAt: 1, endedAt: isDone ? 2 : null, ...bodies[isDone ? 's' : 'S'], ...more } }) as ThreadEvent;
  const first = [user(1), ...items(1, 'ca'), sub(1, false), ...items(1, 'p'), end(1)];
  const keys = (m: ReturnType<typeof model>) => rowsOf(m, folding()).map((r) => r.key);
  const page = (events: ThreadEvent[], from: number, cursor: string | null) => ({ threadId: 't1', events: events.map((event, i) => ({ seq: from + i, at: 1, event })), cursor, hasOlder: cursor !== null });

  it('stays the card it was, when it ends between two turns', () => {
    const before = ['t1:1:0', 'work:t1:1', 'a11', 'sub', 'p10', 'turn:t1:1'];
    expect(keys(model(...first))).toEqual(before);
    expect(keys(model(...first, sub(1, true)))).toEqual(before);
    // Its start and its end come in different pages.
    const newest = applyPage(createThreadModel('t1'), page([sub(1, true), user(2), ...items(2, 'ca'), end(2)], 50, 'c'), 'tail');
    expect(keys(applyPage(newest, page(first, 0, null), 'older'))).toEqual([...before, 't1:2:0', 'work:t1:2', 'a21', 'turn:t1:2']);
  });
  it('is no step of the turn it ends in, whose row stays below its own question', () => {
    const second = [user(2), ...items(2, 'c'), sub(2, true), ...items(2, 'ca'), end(2)];
    const all = ['t1:1:0', 'work:t1:1', 'a11', 'sub', 'p10', 'turn:t1:1', 't1:2:0', 'work:t1:2', 'a21', 'turn:t1:2'];
    const m = model(...first, ...second);
    expect(keys(m)).toEqual(all);
    expect(rowsOf(m, folding()).find((r) => r.key === 'work:t1:2')!.entryIds).toEqual(['c20', 'turn:t1:2']);
    const newest = applyPage(createThreadModel('t1'), page(second, 50, 'c'), 'tail');
    expect(keys(applyPage(newest, page(first, 0, null), 'older'))).toEqual(all);
  });
  it('leaves its own calls in the fold of the turn they began in', () => {
    const call = (n: number, id: string, body: 'c' | 'k', isDone: boolean): ThreadEvent =>
      ({ type: isDone ? 'itemCompleted' : 'itemStarted', item: { id, turnId: `t1:${n}`, startedAt: 1, endedAt: isDone ? 2 : null, ...bodies[body] } }) as ThreadEvent;
    const begun = [user(1), ...items(1, 'c'), sub(1, false), call(1, 'c2', 'c', false), call(1, 'k2', 'k', false), ...items(1, 'a'), end(1)];
    const m = model(...begun, user(2), ...items(2, 'c'), call(2, 'c2', 'c', true), call(2, 'k2', 'k', true), ...items(2, 'a'), end(2));
    expect(keys(m)).toEqual(['t1:1:0', 'work:t1:1', 'sub', 'a10', 'turn:t1:1', 't1:2:0', 'work:t1:2', 'a20', 'turn:t1:2']);
    expect(rowsOf(m, folding()).filter((r) => r.kind === 'work').map((r) => r.entryIds)).toEqual([['c10', 'c2', 'k2', 'turn:t1:1'], ['c20', 'turn:t1:2']]);
  });
  it('does not make the next turn look cut, nor stands in it', () => {
    const second = [user(2), ...items(2, 'ca'), end(2)];
    const cut = (events: ThreadEvent[]) => rowsOf(applyPage(createThreadModel('t1'), page(events, 50, 'c'), 'tail'), folding()).find((r) => r.kind === 'work')!.work!.isCut;
    expect(cut([sub(1, true), ...second])).toBe(false);
    expect(cut(second.slice(1))).toBe(true);
    // The first one held is a later message of the turn.
    expect(cut([{ ...user(2), itemId: 't1:2:4' } as ThreadEvent, ...second.slice(1)])).toBe(true);
    // It still runs in front of the page, and ends with the id of the next turn.
    const carried = applyPage(createThreadModel('t1'), page([sub(1, false), user(2), ...items(2, 'c')], 50, 'c'), 'tail');
    const ended = applyEvents(carried, [sub(2, true), ...items(2, 'a'), end(2)], { visible: true });
    expect(keys(ended)).toEqual(['sub', 't1:2:0', 'work:t1:2', 'a20', 'turn:t1:2']);
    expect(rowsOf(ended, folding()).find((r) => r.kind === 'work')!.work!.isCut).toBe(false);
  });
  it('is a step when it ends with its turn', () => {
    expect(keys(model(user(1), sub(1, false), ...items(1, 'a'), sub(1, true), end(1)))).toEqual(['t1:1:0', 'work:t1:1', 'a10', 'turn:t1:1']);
  });
});

describe('the place in the list', () => {
  const running = [user(1), ...items(1, 'ccca')];
  const before = rowsOf(model(...running), folding());
  const after = rowsOf(model(...running, end(1)), folding());
  const px = before.map(() => 100);

  it('finds a folded row in the row that has it, and an open one in its own', () => {
    expect(after[findRow(after, before[2])].kind).toBe('work');
    const open = rowsOf(model(...running, end(1)), folding({ 't1:1': 'open' }));
    expect(findRow(open, { ...before[2], key: 'other' })).toBe(3);
  });
  it('does not call the rest of a folded turn new', () => {
    expect(appendedRows(before.slice(0, 4), after).map((r) => r.key)).toEqual(['a13']);
    expect(appendedRows(before, after)).toEqual([]);
  });
  it('tells which turn would vanish under the eyes of the user', () => {
    const own = (rows: typeof before, next: typeof before) => foldedTurns(rows, next).map(({ turnId, rows: gone }) => [turnId, ...gone.map((r) => r.key)]);
    expect(own(before, after)).toEqual([['t1:1', 'c10', 'c11', 'c12']]);
    expect(own(after, after)).toEqual([]);
    expect(own(before, rowsOf(model(...running, end(1)), folding({ 't1:1': 'kept' })))).toEqual([]);
    // Closed by hand.
    expect(own(rowsOf(model(...running, end(1)), folding({ 't1:1': 'open' })), after)).toEqual([]);
    const seen = (index: number, height: number) => rowsInView(before, px, { row: before[index], offset: 20 }, height).map((r) => r.key);
    expect(seen(2, 50)).toEqual(['c11']);
    expect(seen(0, 90)).toEqual(['t1:1:0', 'c10']);
    expect(seen(0, 80)).toEqual(['t1:1:0']);
  });
  it('is never the row of a turn, which moves', () => {
    expect(anchorAt(after, [100, 30, 100, 20], 110)).toMatchObject({ row: { key: 'a13' }, offset: -20 });
  });
  it('is beside a row that is gone or was folded far above', () => {
    // From the answer, which stays.
    expect(placeIn(after, { row: before[3], offset: 10 }, before, () => 100)).toEqual({ index: 2, offset: -90, isBeside: true });
    expect(placeIn(after, { row: before[0], offset: 10 }, before, () => 100)).toEqual({ index: 0, offset: 10 });
    expect(placeIn([], { row: before[0], offset: 10 }, before, () => 100)).toBeNull();
    // The end of the turn was dropped, so its steps have rows of their own again.
    const [, work, answer] = after;
    expect(placeIn(before.slice(2, 4), { row: answer, offset: -30 }, [work, answer], () => 100)).toEqual({ index: 0, offset: 70, isBeside: true });
  });
});

describe('the row', () => {
  const src = '../src/renderer/src/';
  let h: any; let cards: any; let folds: any;
  let mounted: Mounted;
  beforeAll(async () => {
    Object.assign(window, { mc: { platform: 'win32', on: () => () => {}, chat: { media: { removed: async () => ({ ok: true, removed: {} }) } } } });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    h = (await import('react')).createElement;
    cards = await import(/* @vite-ignore */ `${src}agent/cards/ChatRowView`);
    folds = await import(/* @vite-ignore */ `${src}agent/turnFolds`);
  });
  afterEach(() => mounted.unmount());
  const show = async (events: ThreadEvent[], kind: string, fold = folding()) => {
    const m = model(...events);
    const row = rowsOf(m, fold).find((r) => r.kind === kind)!;
    mounted = await mount(h(cards.ChatRowViewForTest, { threadId: 't1', cwd: '', row, entries: Object.fromEntries(m.entries) as Record<string, Entry> }));
  };
  const toggle = () => mounted.container.querySelector('[data-testid="chat-work-toggle"]') as HTMLButtonElement;

  it('says how long it took, how many steps there were and how many failed, with at most four pictures', async () => {
    const media = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, name: 'p.png', mime: 'image/png', size: 1, sha256: '', kind: 'image', origin: 'toolResult', width: 9, height: 9 }));
    await show([user(1), ...items(1, 'rf'), ...asked('q', 'command'), ...items(2, ''), ...items(1, 'kc', { media }), end(1)], 'work');
    expect(toggle().textContent).toBe('Worked for 2 min · steps: 4 · failed: 2');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().closest('.chat-row')!.getAttribute('data-testid')).toBe('chat-row-work:t1:1');
    expect(mounted.container.querySelectorAll('img')).toHaveLength(4);
    expect(await axeViolations(mounted.container)).toEqual([]);
  });
  it('counts a failure without an exit code', async () => {
    await show([user(1), ...items(1, 'cc', { exitCode: null, isError: true }), ...items(2, ''), end(1)], 'work');
    expect(toggle().textContent).toBe('Worked for 2 min · steps: 2 · failed: 2');
  });
  it('counts the steps the user refused apart from those that failed', async () => {
    const answered = (id: string, kind: string, decision: object, details: object | null = null): ThreadEvent[] => [
      { type: 'approval', request: { requestId: id, kind, summary: '', details, options: [] } } as unknown as ThreadEvent,
      { type: 'approvalDone', requestId: id, decision: { optionId: 'x', kind: 'deny', by: 'user', ...decision } } as ThreadEvent,
    ];
    const rm = { command: 'rm -rf dist' };
    const item = { id: 'rm', turnId: 't1:1', startedAt: 1, endedAt: null, ...bodies.c, ...rm, exitCode: null };
    const begun = { type: 'itemStarted', item } as ThreadEvent;
    const denied = { type: 'itemCompleted', item: { ...item, endedAt: 2, isError: true } } as ThreadEvent;
    const count = async (...events: ThreadEvent[]) => {
      await show([user(1), ...events, end(1)], 'work');
      const text = toggle().textContent!.replace('Worked for 2 min · ', '');
      // The red is for what failed.
      expect(mounted.container.querySelector('.chat-work__failed')?.textContent ?? '').not.toContain('denied');
      await mounted.unmount();
      return text;
    };
    expect(await count(begun, ...answered('q', 'command', {}, rm), denied)).toBe('steps: 1 · denied: 1');
    // A command that ran and failed stays a failure, whichever came first.
    expect(await count(begun, ...items(1, 'c'), ...answered('q', 'command', { kind: 'cancel' }, rm), denied)).toBe('steps: 2 · failed: 1 · denied: 1');
    // A change that was not applied (Codex), then a denied edit (Claude), each after a tool that failed on its own.
    expect(await count(...items(1, 'kf'), ...answered('q', 'fileChange', {}))).toBe('steps: 2 · failed: 1 · denied: 1');
    expect(await count(...items(1, 'kk'), ...answered('q', 'fileChange', {}), ...answered('r', 'tool', { kind: 'allowOnce' }))).toBe('steps: 2 · failed: 1 · denied: 1');
    // A refused page is no failure, and the tool that failed after it stays one.
    expect(await count(...items(1, 'wk'), ...answered('q', 'tool', {}, { tool: 'WebFetch', input: {} }))).toBe('steps: 2 · failed: 1 · denied: 1');
    // Nobody refused what ran out of time, and more permissions are no step.
    expect(await count(begun, ...answered('q', 'command', { by: 'timeout' }, rm), denied)).toBe('steps: 1 · failed: 1');
    expect(await count(...items(1, 'k'), ...answered('q', 'permissions', {}))).toBe('steps: 1 · failed: 1');
    mounted = await mount(h('div'));
  });
  it('does not count what only the stop of the turn ended as failed', async () => {
    const at = Date.now();
    const count = async (status: TurnStatus['status'], ...events: ThreadEvent[]) => {
      await show([user(1), ...events, end(1, status), user(2)], 'work');
      const text = toggle().textContent!.replace('Worked for 2 min · ', '');
      await mounted.unmount();
      return text;
    };
    const cut = { endedAt: at };
    const question = items(1, 'k', { ...cut, name: 'AskUserQuestion' });
    expect(await count('interrupted', ...question)).toBe('steps: 1');
    expect(await count('interrupted', ...items(1, 's', { ...cut, status: 'failed' }), ...items(1, 'c', { ...cut, exitCode: null, isError: true }))).toBe('steps: 2');
    // What told why it failed did fail, and so did what ended long before the stop.
    expect(await count('interrupted', ...items(1, 'k', { ...cut, id: 'told', resultSummary: 'no such file' }), ...question)).toBe('steps: 2 · failed: 1');
    expect(await count('interrupted', ...items(1, 's', { endedAt: at - 60_000, status: 'failed' }), ...question)).toBe('steps: 2 · failed: 1');
    expect(await count('interrupted', ...items(1, 'c', cut))).toBe('steps: 1 · failed: 1');
    // Nobody stopped this one.
    expect(await count('failed', ...question)).toBe('steps: 1 · failed: 1');
    mounted = await mount(h('div'));
  });
  it('does not call the loaded steps all of them', async () => {
    const page = (events: ThreadEvent[], from: number, cursor: string | null) => ({ threadId: 't1', events: events.map((event, i) => ({ seq: from + i, at: 1, event })), cursor, hasOlder: cursor !== null });
    const all = [user(1), ...items(1, 'crra'), end(1)];
    const newest = applyPage(createThreadModel('t1'), page(all.slice(2), 2, 'c'), 'tail');
    const draw = async (m: ReturnType<typeof model>) => {
      const row = rowsOf(m, folding()).find((r) => r.kind === 'work')!;
      mounted = await mount(h(cards.ChatRowViewForTest, { threadId: 't1', cwd: '', row, entries: Object.fromEntries(m.entries) as Record<string, Entry> }));
      return row.version;
    };
    const version = await draw(newest);
    expect(toggle().textContent).toBe('Worked for 2 min');
    await mounted.unmount();
    // With every step held, the row still changes when the page with the beginning comes.
    const held = applyPage(createThreadModel('t1'), page(all.slice(1), 1, 'c'), 'tail');
    const cut = await draw(held);
    expect(toggle().textContent).toBe('Worked for 2 min · failed: at least 1');
    await mounted.unmount();
    expect(await draw(applyPage(held, page(all.slice(0, 1), 0, null), 'older'))).not.toBe(cut);
    expect(toggle().textContent).toBe('Worked for 2 min · steps: 3 · failed: 1');
    expect(version).not.toBe(cut);
  });
  it('opens and closes the turn', async () => {
    const seen: Folding[] = [];
    const Probe = () => { seen.push(folds.useFolding()); return null; };
    const probe = await mount(h(Probe));
    await show([user(1), ...items(1, 'c'), end(1)], 'work');
    await act(async () => { toggle().click(); });
    expect(seen.at(-1)!.chosen.get('t1:1')).toBe('open');
    await mounted.unmount();
    await show([user(1), ...items(1, 'c'), end(1)], 'work', folding({ 't1:1': 'open' }));
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    await act(async () => { toggle().click(); });
    expect(seen.at(-1)!.chosen.get('t1:1')).toBe('folded');
    await probe.unmount();
  });
  it('opens a group of steps with the turn', async () => {
    await show([user(1), ...items(1, 'rr'), end(1)], 'steps', folding({ 't1:1': 'open' }));
    expect(mounted.container.querySelector('[data-testid="chat-steps-toggle"]')!.getAttribute('aria-expanded')).toBe('true');
  });
  it('says the time of the turn once', async () => {
    const usage: ThreadEvent = { type: 'usage', turnId: 't1:1', model: 'opus', tokens: { inputUncached: 1, inputCached: 0, cacheWrite5m: null, cacheWrite1h: null, output: 1, reasoning: null } as never, reportedCostUsd: null, source: 'turn' as never };
    await show([user(1), usage, ...items(1, 'c'), end(1)], 'turnFooter');
    expect(mounted.container.textContent).toContain('opus');
    expect(mounted.container.textContent).not.toContain('2 min');
    await mounted.unmount();
    await show([user(1), usage, ...items(1, 'a'), end(1)], 'turnFooter');
    expect(mounted.container.textContent).toContain('2 min');
  });
});
