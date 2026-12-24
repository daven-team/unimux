// @vitest-environment jsdom
// The steps of a finished turn as one row.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyEvents, applyPage, createThreadModel, rowsOf, type Entry, type Folding, type FoldState } from '../src/renderer/src/agent/threadModel';
import { appendedRows, findRow, foldedInView } from '../src/renderer/src/agent/scrollFollow';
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
  it('counts pictures of folded steps to the height of the row, and of open ones to theirs', () => {
    const media = [{ id: 'p', name: 'p.png', mime: 'image/png', size: 1, sha256: '', kind: 'image', origin: 'toolResult', width: 9, height: 9 }] as ChatMedia[];
    const m = model(user(1), ...items(1, 'k', { media }), end(1));
    const [, closed] = rowsOf(m, folding());
    expect(estimateRowHeight(closed, 800)).toBeGreaterThan(estimateRowHeight({ kind: 'work' }, 800));
    const [, open, steps] = rowsOf(m, folding({ 't1:1': 'open' }));
    expect([open.media, steps.media]).toEqual([undefined, media]);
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
    expect(appendedRows(before.slice(0, 4), after)).toBe(1);
    expect(appendedRows(before, after)).toBe(0);
  });
  it('tells which turn would vanish under the eyes of the user', () => {
    const see = (index: number, height: number) => foldedInView(before, after, px, { row: before[index], offset: 20 }, height);
    expect(see(2, 50)).toEqual(['t1:1']);
    expect(see(0, 90)).toEqual(['t1:1']);
    expect(see(0, 70)).toEqual([]);
    expect(see(4, 500)).toEqual([]);
    expect(foldedInView(after, after, px, { row: after[1], offset: 0 }, 500)).toEqual([]);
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
