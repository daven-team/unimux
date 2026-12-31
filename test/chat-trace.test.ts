// @vitest-environment jsdom
/** The dialog "Przebieg": its rows, its axis, and what the keyboard and a screen reader get of it. */
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceStep, TurnTrace } from '../src/shared/chatTrace';
import { axeViolations, mount, press, type Mounted } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src = '../src/renderer/src/';
const { rowsOfTrace, spokenRow, ticksOf } = await import(/* @vite-ignore */ `${src}agent/trace/traceRows`);
const AT = 1_000_000;
const step = (id: string, from: number, to: number | null, more: Partial<TraceStep> = {}): TraceStep => ({ id, kind: 'tool', itemId: id, label: id, startedAt: AT + from, endedAt: to === null ? null : AT + to, ...more });
const steps = [
  step('model:0', 0, 2000, { kind: 'model', itemId: undefined, label: '', estimated: true }),
  step('npm test', 2000, 14_000, { failed: true, error: '2 failed' }),
  step('wait:1', 14_000, 74_000, { kind: 'waiting', itemId: undefined, label: 'git push' }),
  step('git push', 74_000, 75_000),
  step('a1', 75_000, 76_000, { kind: 'answer', label: 'Done' }),
];
const trace: TurnTrace = { turnId: 't:1', startedAt: AT, endedAt: AT + 76_000, steps, tools: 2, errors: 1, costUsd: 0.12, slowest: 'wait:1', tokens: { inputUncached: 1000, inputCached: null, cacheWrite5m: null, cacheWrite1h: null, output: 200, reasoning: null } };
const labelsOf = (length: number): string[] => ticksOf(length, 5).map(({ label }: { label: string }) => label);
const plain = (key: string): string => key;
const idsOf = (rows: readonly TraceStep[]) => rows.map(({ id }) => id);

describe('the rows of a trace', () => {
  const end = trace.endedAt!;
  it('are found by their words, and shown by what went wrong or took long', () => {
    expect(idsOf(rowsOfTrace(trace, 'all', '', end, plain))).toEqual(idsOf(steps));
    expect(idsOf(rowsOfTrace(trace, 'all', 'PUSH git', end, plain))).toEqual(['wait:1', 'git push']);
    expect(idsOf(rowsOfTrace(trace, 'all', '2 failed', end, plain))).toEqual(['npm test']);
    expect(idsOf(rowsOfTrace(trace, 'all', 'zgodę', end, plain))).toEqual(['wait:1']);
    expect(idsOf(rowsOfTrace(trace, 'failed', '', end, plain))).toEqual(['npm test']);
    expect(idsOf(rowsOfTrace(trace, 'slowest', '', end, plain)).slice(0, 2)).toEqual(['wait:1', 'npm test']);
    expect(idsOf(trace.steps)).toEqual(idsOf(steps));
  });

  it('are read as one sentence', () => {
    expect(spokenRow(steps[1], trace, end, plain as never)).toBe('Narzędzie npm test, 12 s, błąd, 2 failed');
    expect(spokenRow(steps[2], trace, end, plain as never)).toBe('Czekanie na Twoją zgodę git push, 1 min, Najdłużej');
    expect(spokenRow(step('x', 0, null), trace, end, plain as never)).toBe('Narzędzie x, 1 min 16 s, trwa');
  });

  it('stand on an axis with round times', () => {
    expect(labelsOf(76_000)).toEqual(['30 s', '1 min']);
    expect(labelsOf(900)).toEqual(['0.2 s', '0.4 s', '0.6 s', '0.8 s']);
    expect(ticksOf(0, 5)).toEqual([]);
    expect(ticksOf(20 * 3_600_000, 5).length).toBeLessThanOrEqual(5);
  });
});

describe('the dialog', () => {
  let React: any; let TraceHost: any; let store: any; let wire: any; let reveal: any;
  let mounted: Mounted;
  const read = vi.fn();
  const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
  const rows = () => [...document.querySelectorAll('[role="option"]')] as HTMLElement[];
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 50)); });

  beforeAll(async () => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Object.assign(window, { mc: { platform: 'win32', on: () => () => undefined, chat: { trace: read, read: async (threadId: string) => ({ ok: true, page: { threadId, events: [], cursor: null, hasOlder: false } }), visible: vi.fn() }, applyStateEdit: () => new Promise(() => undefined) } });
    React = await import('react');
    const load = (path: string) => import(/* @vite-ignore */ src + path);
    const app = await load('store');
    app.update((s: any) => ({ ...s, settings: { ...s.settings, language: 'en' } }));
    ({ TraceHost } = await load('agent/trace/TraceHost'));
    await load('agent/trace/TraceDialog');
    store = await load('agent/trace/traceStore');
    reveal = await load('agent/message/reveal');
    wire = (await load('agent/wire')).chatWire();
  });
  beforeEach(async () => {
    read.mockReset().mockResolvedValue({ ok: true, trace });
    mounted = await mount(React.createElement(TraceHost));
    await act(async () => store.openTrace('t', 't:1'));
    await settle();
  });
  afterEach(async () => {
    await act(async () => store.closeTrace());
    await mounted.unmount();
  });

  it('tells the turn in one line and names the longest step', async () => {
    expect(q('chat-trace-facts').textContent).toBe('1 min 16 s · Tools: 2 · Errors: 1 · Tokens: 1.2K · $0.12');
    expect(rows()[2].textContent).toContain('Longest');
    expect((rows()[1].querySelector('.ui-timeline__bar') as HTMLElement).style.width).toMatch(/^15\.78/);
    expect(await axeViolations(q('chat-trace'))).toEqual([]);
  });

  it('is used with the keyboard, and Enter leads to the step', async () => {
    const list = q('chat-trace-rows');
    await press(list, 'ArrowDown');
    expect(rows()[1].getAttribute('aria-selected')).toBe('true');
    expect(list.getAttribute('aria-activedescendant')).toBe(rows()[1].id);
    let shown: unknown = null;
    const Seen = () => { shown = reveal.useRevealed('t'); return null; };
    const seen = await mount(React.createElement(Seen));
    // The time of the model has no place in the chat.
    await press(list, 'Home');
    await press(list, 'Enter');
    expect(q('chat-trace')).not.toBeNull();
    await press(list, 'ArrowDown');
    await act(async () => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(q('chat-trace')).toBeNull();
    // It is not in the chat of this test, but it was asked for.
    expect(shown).toBeNull();
    await settle();
    await seen.unmount();
  });

  it('has its own search behind Ctrl+F', async () => {
    const field = q('chat-trace-search').querySelector('input')!;
    q('chat-trace-rows').focus();
    await act(async () => { q('chat-trace-rows').dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(field);
  });

  it('reads a turn that runs again as it goes on, and says why it cannot', async () => {
    await act(async () => store.closeTrace());
    read.mockResolvedValue({ ok: true, trace: { ...trace, turnId: 't:2', endedAt: null } });
    await act(async () => store.openTrace('t', 't:2'));
    await settle();
    expect(q('chat-trace-facts').textContent).toContain('running');
    const before = read.mock.calls.length;
    read.mockResolvedValue({ ok: false, code: 'refused', key: 'Tej wiadomości nie ma już w czacie.' });
    vi.useFakeTimers();
    for (let i = 0; i < 5; i++) wire.push({ seq: i, threads: [{ threadId: 't', events: [] }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    vi.useRealTimers();
    expect(read.mock.calls.length).toBe(before + 1);
    // What was read stays in sight.
    expect(rows()).toHaveLength(5);
    await act(async () => store.closeTrace());
    await act(async () => store.openTrace('t', 't:3'));
    await settle();
    expect(q('chat-trace').textContent).toContain('This message is not in the chat any more.');
  });
});
