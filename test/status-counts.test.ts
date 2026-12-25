// The one mark of a grid, a project and a folder (shared/statusCounts.ts): what its cells need from the user, the most important first.
import { describe, expect, it } from 'vitest';
import { GROUP_STATES, NO_COUNTS, markOf, projectCountsKey, statusCountsKey, statusCountsOf, sumCounts } from '../src/shared/statusCounts';
import type { CellStatus } from '../src/shared/status';
import { ATTENTION_KINDS, seeMark, type WaitKind, type WaitMark } from '../src/shared/waiting';

const projects = [
  { id: 'p', tabs: [{ id: 'g', cells: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, { id: 'h', cells: [{ id: 'd' }] }] },
  { id: 'q', tabs: [{ id: 'i', cells: [{ id: 'e' }] }] },
];
const waits = (kind: WaitKind): WaitMark => ({ kind, since: 1000 });
const read = (kind: WaitKind): WaitMark => seeMark(waits(kind), 2000);
const counts = (statuses: Record<string, CellStatus>, marks: Record<string, WaitMark> = {}) => (key: string) => statusCountsOf(projects, statuses, marks)[key] ?? NO_COUNTS;

describe('the mark of a grid and a project', () => {
  it('shows a cell that asks before one that finished', () => {
    const of = counts({ a: 'waiting', b: 'waiting', c: 'working' }, { a: waits('done'), b: waits('permission') });
    expect(of('g')).toEqual({ ...NO_COUNTS, needsYou: 1, unread: 1, working: 1 });
    expect([markOf(of('g')), markOf(of(projectCountsKey('p'))), markOf(of('h')), markOf(of('i'))]).toEqual(['needsYou', 'needsYou', null, null]);
  });

  it('asks for the user with every kind of question, also after they have seen it', () => {
    for (const kind of ATTENTION_KINDS) for (const mark of [waits(kind), read(kind)]) expect(markOf(counts({ a: 'waiting' }, { a: mark })('g')), kind).toBe('needsYou');
  });

  it('counts nothing that was read', () => {
    for (const kind of ['done', 'error', 'limit', 'failed'] as const) {
      const status = kind === 'failed' ? 'exited' : 'waiting';
      expect(markOf(counts({ a: status }, { a: waits(kind) })('g')), kind).not.toBeNull();
      expect(counts({ a: status }, { a: read(kind) })('g'), kind).toEqual(NO_COUNTS);
    }
  });

  it('never takes a turn that the user interrupted for a finished one, read or not', () => {
    for (const mark of [waits('interrupted'), read('interrupted')]) expect(counts({ a: 'waiting' }, { a: mark })('g')).toEqual(NO_COUNTS);
  });

  it('keeps a failure, a limit and a finished turn apart, in this order', () => {
    const only = (kind: WaitKind) => markOf(counts({ a: 'waiting' }, { a: waits(kind) })('g'));
    expect((['error', 'failed', 'limit', 'done'] as const).map(only)).toEqual(['failed', 'failed', 'limit', 'unread']);
    const left = { needsYou: 1, failed: 1, limit: 1, unread: 1, working: 1 };
    const order = GROUP_STATES.map(() => { const mark = markOf(left)!; left[mark] = 0; return mark; });
    expect(order).toEqual(['needsYou', 'failed', 'limit', 'unread', 'working']);
    expect(markOf(left)).toBeNull();
  });

  it('says nothing about a process that ended well and about cells at rest', () => {
    expect(statusCountsOf(projects, { a: 'exited', b: 'idle' }, {})).toEqual({});
  });

  it('takes a cell that works again for working, whatever it waited for before', () => {
    expect(counts({ a: 'working' }, { a: waits('permission') })('g')).toEqual({ ...NO_COUNTS, working: 1 });
  });

  it('adds the grids of a project and the projects of a folder', () => {
    const of = counts({ a: 'working', d: 'waiting', e: 'waiting' }, { d: waits('done'), e: waits('question') });
    expect(of(projectCountsKey('p'))).toEqual({ ...NO_COUNTS, unread: 1, working: 1 });
    expect(sumCounts([of(projectCountsKey('p')), of(projectCountsKey('q'))])).toEqual({ ...NO_COUNTS, needsYou: 1, unread: 1, working: 1 });
    expect(sumCounts([])).toEqual(NO_COUNTS);
  });
});

describe('the key that draws the marks again', () => {
  const key = (statuses: Record<string, CellStatus>, marks: Record<string, WaitMark> = {}) => statusCountsKey(projects, statuses, marks);

  it('stays for a flip that keeps the mark and the numbers', () => {
    expect(key({ a: 'idle', b: 'working' })).toBe(key({ a: 'working', b: 'idle' }));
    expect(key({ a: 'waiting' }, { a: waits('question') })).toBe(key({ a: 'waiting' }, { a: waits('permission') }));
    expect(key({ a: 'waiting' }, { a: read('done') })).toBe(key({ a: 'idle' }));
    expect(key({ a: 'exited' })).toBe(key({ a: 'idle' }));
  });

  it('changes with a mark or a number', () => {
    const one = key({ a: 'waiting' }, { a: waits('done') });
    expect(key({ a: 'waiting' }, { a: waits('permission') })).not.toBe(one);
    expect(key({ a: 'waiting' }, { a: read('done') })).not.toBe(one);
    expect(key({ a: 'waiting', b: 'waiting' }, { a: waits('done'), b: waits('done') })).not.toBe(one);
  });
});
