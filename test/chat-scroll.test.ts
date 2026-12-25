import { describe, expect, it } from 'vitest';
import { anchorAfterPrepend, anchorAt, appendedRows, findRow, followDecision, followsAfterScroll, isAtBottom } from '../src/renderer/src/agent/scrollFollow';
import { estimateRowHeight, RowHeightCache } from '../src/renderer/src/agent/rowHeights';
import type { ChatRow, RowKind } from '../src/renderer/src/agent/threadModel';

const row = (key: string, kind: RowKind = 'assistant', entryIds: string[] = [key]): ChatRow => ({ key, kind, entryIds, version: 1 });

describe('chat scrolling', () => {
  it('counts 24 px from the end as the bottom', () => {
    expect(isAtBottom({ scrollTop: 976, scrollHeight: 1600, clientHeight: 600 })).toBe(true);
    expect(isAtBottom({ scrollTop: 900, scrollHeight: 1600, clientHeight: 600 })).toBe(false);
  });
  it('keeps the reading position when rows arrive above the fold', () => {
    expect(followDecision(false, 'append')).toBe('badge');
    expect(followDecision(false, 'grow')).toBe('keep');
    expect(followDecision(true, 'append')).toBe('scroll');
    expect(anchorAfterPrepend(10, [120, 40])).toBe(170);
  });
  it('measures a row once per version and forgets all on a width change', () => {
    const c = new RowHeightCache(() => 80);
    const row = { key: 'a1', kind: 'assistant' as const, entryIds: ['a1'], version: 1 };
    expect(c.height(row)).toBe(80);
    expect(c.measured(row, 200)).toBe(true);
    expect(c.measured(row, 200)).toBe(false);
    expect(c.height({ ...row, version: 2 })).toBe(80);
    c.setWidth(500);
    expect(c.height(row)).toBe(80);
  });

  it('expects a row that streams on to be as high as it was a moment ago', () => {
    const c = new RowHeightCache(estimateRowHeight);
    c.setWidth(500);
    expect(c.expected(row('a1'))).toBe(96);
    c.measured(row('a1'), 4000);
    expect(c.expected({ ...row('a1'), version: 2 })).toBe(4000);
    expect(c.measured({ ...row('a1'), version: 2 }, 4000)).toBe(false);
    expect(c.height({ ...row('a1'), version: 2 })).toBe(4000);
    c.setWidth(500.5);
    expect(c.expected(row('a1'))).toBe(4000);
    c.setWidth(520);
    expect(c.expected(row('a1'))).toBe(96);
  });

  it('stops following on the first pixel up and follows again at the bottom', () => {
    const box = (scrollTop: number) => ({ scrollTop, scrollHeight: 1600, clientHeight: 600 });
    expect(followsAfterScroll(box(995), 1000, true)).toBe(false);
    expect(followsAfterScroll(box(990), 985, false)).toBe(true);
    expect(followsAfterScroll(box(500), 400, false)).toBe(false);
    // The rows got shorter and the browser moved the view to the new end.
    expect(followsAfterScroll(box(1000), 1400, true)).toBe(true);
    // The rows grew after the list scrolled itself.
    expect(followsAfterScroll(box(900), 900, true)).toBe(true);
  });

  it('finds the row being read again, also when an older page grew its group of steps', () => {
    const anchor = anchorAt([row('u1', 'user'), row('steps:r5', 'steps', ['r5', 'r6'])], [56, 36], 66);
    expect(anchor).toMatchObject({ row: { key: 'steps:r5' }, offset: 10 });
    expect(findRow([row('u0', 'user'), row('steps:r1', 'steps', ['r1', 'r5', 'r6']), row('a1')], anchor!.row)).toBe(1);
    expect(findRow([row('u0', 'user')], anchor!.row)).toBe(-1);
    expect(anchorAt([row('a')], [40], 500)).toMatchObject({ row: { key: 'a' }, offset: 500 });
    expect(anchorAt([], [], 0)).toBeNull();
  });

  it('counts the messages added at the end, without the ends of turns', () => {
    const before = [row('u1', 'user'), row('a1')];
    expect(appendedRows(before, [row('u0', 'user'), ...before])).toEqual([]);
    expect(appendedRows(before, [...before, row('turn:1', 'stopped'), row('u2', 'user'), row('a2')]).map((r) => r.key)).toEqual(['u2', 'a2']);
    expect(appendedRows(before, [row('x')])).toEqual([]);
  });
});
