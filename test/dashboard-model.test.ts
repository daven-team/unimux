import { describe, expect, it } from 'vitest';
import { applyChange, cardSpan, decodeDashboard, emptyDashboard, CARD_SPANS, DASHBOARD_LIMITS, type Actor, type CardBody, type Change, type Dashboard } from '../src/shared/dashboard';

const cell: Actor = { ownerKind: 'cell', ownerId: 'c1', user: false };
const other: Actor = { ownerKind: 'thread', ownerId: 't9', user: false };
const user: Actor = { ownerKind: 'cell', ownerId: '', user: true };
const runner: Actor = { ownerKind: 'cell', ownerId: '', user: false, runner: true };
const stat: CardBody = { kind: 'stat', value: 42, caption: 'open PRs' };
const ok = (r: ReturnType<typeof applyChange>): Dashboard => { if (!r.ok) throw new Error(r.refusal.detail); return r.dashboard; };
const add = (d: Dashboard, id: string, more: Partial<Extract<Change, { kind: 'add' }>> = {}, actor = cell) =>
  applyChange(d, { kind: 'add', id, projectId: 'p1', title: `Card ${id}`, request: 'show PRs', size: 'small', body: stat, ...more }, actor, 1000);

describe('dashboard applyChange', () => {
  it('adds cards in order, moves and compacts positions after a removal', () => {
    let d = ok(add(ok(add(ok(add(emptyDashboard(), 'a')), 'b')), 'c'));
    expect(d.cards.map((c) => [c.id, c.position])).toEqual([['a', 0], ['b', 1], ['c', 2]]);
    d = ok(applyChange(d, { kind: 'move', id: 'c', position: 0 }, user, 2000));
    expect(d.cards.map((c) => c.id)).toEqual(['c', 'a', 'b']);
    d = ok(applyChange(d, { kind: 'remove', id: 'a' }, user, 3000));
    expect(d.cards.map((c) => [c.id, c.position])).toEqual([['c', 0], ['b', 1]]);
    expect(d.revision).toBe(5);
  });
  it('refuses the 61st card with limit', () => {
    let d = emptyDashboard();
    for (let i = 0; i < DASHBOARD_LIMITS.cards; i++) d = ok(add(d, `c${i}`));
    const r = add(d, 'one-more');
    expect(r.ok ? null : r.refusal.code).toBe('limit');
  });
  it('counts characters as code points (an emoji counts once)', () => {
    expect(add(emptyDashboard(), 'e', { title: '\u{1F600}'.repeat(80) }).ok).toBe(true);
    const r = add(emptyDashboard(), 'e', { title: '\u{1F600}'.repeat(81) });
    expect(r.ok ? null : r.refusal.code).toBe('content');
  });
  it('lets an agent change only its own cards; the user may move, resize, remove and pause any', () => {
    const d = ok(add(emptyDashboard(), 'a'));
    const denied = applyChange(d, { kind: 'update', id: 'a', title: 'Mine now' }, other, 2000);
    expect(denied.ok ? null : denied.refusal.code).toBe('notOwner');
    expect(applyChange(d, { kind: 'resize', id: 'a', size: 'wide' }, user, 2000).ok).toBe(true);
    expect(applyChange(d, { kind: 'pauseRefresh', id: 'a', paused: true }, user, 2000).ok).toBe(true);
    const byHand = add(d, 'x', {}, user);
    expect(byHand.ok ? null : byHand.refusal.code).toBe('notOwner');
  });
  it('validates bodies', () => {
    const bad: CardBody[] = [
      { kind: 'numbers', items: [{ label: 'one', value: 1 }] },
      { kind: 'stat', value: 1, trend: [1] },
      { kind: 'table', columns: ['a', 'b'], rows: [['1']] },
      { kind: 'table', columns: ['a'], rows: Array.from({ length: 51 }, () => ['x']) },
      { kind: 'text', markdown: 'x'.repeat(2001) },
      { kind: 'stat', value: Number.NaN },
    ];
    for (const body of bad) { const r = add(emptyDashboard(), 'b', { body }); expect(r.ok ? null : r.refusal.code).toBe('content'); }
    const chart = add(emptyDashboard(), 'b', { body: { kind: 'chart', source: 'type: pie\nx,y\n1,2' } });
    expect(chart.ok ? null : chart.refusal.code).toBe('chart');
    const big = add(emptyDashboard(), 'b', { body: { kind: 'chart', source: 'x'.repeat(20_001) } });
    expect(big.ok ? null : big.refusal.code).toBe('chart');
    const size = applyChange(ok(add(emptyDashboard(), 'a')), { kind: 'resize', id: 'a', size: 'huge' as never }, user, 1);
    expect(size.ok ? null : size.refusal.code).toBe('size');
  });
  it('takes a size by name, by columns and rows, or by one of them', () => {
    let d = ok(add(emptyDashboard(), 'a', { size: undefined, cols: 3, rows: 2 }));
    // The closest name stands beside them, for a build that knows only names.
    expect(d.cards[0]).toMatchObject({ size: 'large', cols: 3, rows: 2 });
    d = ok(applyChange(d, { kind: 'resize', id: 'a', rows: 4 }, user, 2));
    expect([d.cards[0].size, cardSpan(d.cards[0])]).toEqual(['fullTall', { cols: 3, rows: 4 }]);
    d = ok(applyChange(d, { kind: 'update', id: 'a', title: 'T' }, cell, 3));
    expect(cardSpan(d.cards[0])).toEqual({ cols: 3, rows: 4 });
    expect(decodeDashboard(JSON.parse(JSON.stringify(d)))).toStrictEqual(d);
    d = ok(applyChange(d, { kind: 'resize', id: 'a', cols: 4, rows: 2 }, user, 4));
    expect(d.cards[0].size).toBe('full');
    expect(d.cards[0]).not.toHaveProperty('cols');
    for (const bad of [{}, { cols: 0 }, { rows: 5 }, { cols: 1.5 }]) {
      const r = applyChange(d, { kind: 'resize', id: 'a', ...bad }, user, 5);
      expect(r.ok ? null : r.refusal.code).toBe('size');
    }
    const none = add(emptyDashboard(), 'b', { size: undefined });
    expect(none.ok ? null : none.refusal.code).toBe('size');
  });
  it('keeps the last good body on a failed refresh, counts failures, and resets them on success', () => {
    let d = ok(add(emptyDashboard(), 'a'));
    d = ok(applyChange(d, { kind: 'setRefresh', id: 'a', refresh: { argv: ['node', '.unimux/dashboard/prs.js'], everySeconds: 600, parse: 'auto' } }, cell, 2000));
    d = ok(applyChange(d, { kind: 'refreshResult', id: 'a', at: 3000, result: { ok: false, failKind: 'timeout', message: 'timed out' } }, runner, 3000));
    expect(d.cards[0]).toMatchObject({ body: stat, failures: 1, lastRefresh: { at: 3000, ok: false, kind: 'timeout' } });
    d = ok(applyChange(d, { kind: 'refreshResult', id: 'a', at: 4000, result: { ok: true, body: { kind: 'stat', value: 7 } } }, runner, 4000));
    expect(d.cards[0]).toMatchObject({ body: { kind: 'stat', value: 7 }, failures: 0, bodyFrom: 'script', lastRefresh: { at: 4000, ok: true } });
    const wrongKind = applyChange(d, { kind: 'refreshResult', id: 'a', at: 5000, result: { ok: true, body: { kind: 'text', markdown: 'x' } } }, runner, 5000);
    expect(wrongKind.ok ? null : wrongKind.refusal.code).toBe('content');
    const notRunner = applyChange(d, { kind: 'refreshResult', id: 'a', at: 5000, result: { ok: true, body: stat } }, user, 5000);
    expect(notRunner.ok ? null : notRunner.refusal.code).toBe('notOwner');
  });
  it('checks refresh specs', () => {
    const d = ok(add(emptyDashboard(), 'a'));
    const spec = (refresh: object) => applyChange(d, { kind: 'setRefresh', id: 'a', refresh: refresh as never }, cell, 2);
    for (const bad of [{ argv: [], everySeconds: 600, parse: 'auto' }, { argv: ['node'], everySeconds: 59, parse: 'auto' },
      { argv: Array(33).fill('x'), everySeconds: 600, parse: 'auto' }, { argv: ['node'], everySeconds: 86_401, parse: 'json' }]) {
      const r = spec(bad); expect(r.ok ? null : r.refusal.code).toBe('refresh');
    }
    const global = ok(add(emptyDashboard(), 'g', { projectId: undefined }));
    const r = applyChange(global, { kind: 'setRefresh', id: 'g', refresh: { argv: ['node'], everySeconds: 600, parse: 'auto' } }, cell, 2);
    expect(r.ok ? null : r.refusal.code).toBe('refresh');
  });
  it('keeps one main page, owner-only page changes, 512 KB in UTF-8 bytes and 30 pages', () => {
    const page = (id: string, main = false, content = '# hi') => ({ kind: 'pageCreate', id, title: id, pageKind: 'markdown', content, main } as const);
    let d = ok(applyChange(emptyDashboard(), page('p1', true), cell, 1));
    d = ok(applyChange(d, page('p2', true), cell, 2));
    expect(d.pages.map((p) => [p.id, !!p.main])).toEqual([['p1', false], ['p2', true]]);
    const foreign = applyChange(d, { kind: 'pageRemove', id: 'p1' }, other, 3);
    expect(foreign.ok ? null : foreign.refusal.code).toBe('notOwner');
    const big = applyChange(d, page('p3', false, '\u0105'.repeat(262_145)), cell, 3);
    expect(big.ok ? null : big.refusal.code).toBe('content');
    for (let i = 3; i <= 30; i++) d = ok(applyChange(d, page(`p${i}`), cell, i));
    const r = applyChange(d, page('p31'), cell, 31);
    expect(r.ok ? null : r.refusal.code).toBe('limit');
  });
  it('never touches the snapshot and writes plain JSON without undefined or false keys', () => {
    const before = ok(add(emptyDashboard(), 'a', { projectId: undefined, body: { kind: 'stat', value: 1, caption: undefined } }));
    const frozen = structuredClone(before);
    let d = ok(applyChange(before, { kind: 'pauseRefresh', id: 'a', paused: true }, user, 2));
    d = ok(applyChange(d, { kind: 'pauseRefresh', id: 'a', paused: false }, user, 3));
    d = ok(applyChange(d, { kind: 'pageCreate', id: 'p', title: ' P ', pageKind: 'html', content: 'x', main: false }, cell, 4));
    expect(before).toEqual(frozen);
    expect(d).toStrictEqual(JSON.parse(JSON.stringify(d)));
    expect(Object.keys(d.cards[0])).not.toContain('refreshPaused');
    expect(d.pages[0]).toStrictEqual({ id: 'p', ownerKind: 'cell', ownerId: 'c1', title: 'P', kind: 'html', content: 'x', rev: 4, updatedAt: 4 });
    expect(decodeDashboard(d)).toStrictEqual(d);
  });
  it('raises the page rev only when its content changes', () => {
    let d = ok(applyChange(emptyDashboard(), { kind: 'pageCreate', id: 'p', title: 'P', pageKind: 'markdown', content: 'x' }, cell, 1));
    d = ok(applyChange(d, { kind: 'pageUpdate', id: 'p', title: 'Q', main: true }, cell, 2));
    expect(d.pages[0]).toMatchObject({ title: 'Q', main: true, rev: 1, updatedAt: 2 });
    d = ok(applyChange(d, { kind: 'pageUpdate', id: 'p', content: 'y' }, cell, 3));
    expect(d.pages[0]).toMatchObject({ content: 'y', main: true, rev: 3 });
    expect(ok(applyChange(d, { kind: 'pageRemove', id: 'p' }, user, 4)).pages).toEqual([]);
  });
  it('removes every trace of a refresh and refuses results for a card without one', () => {
    let d = ok(add(emptyDashboard(), 'a'));
    const refresh = { argv: ['node', 'x.js'], everySeconds: 60, parse: 'json' } as const;
    d = ok(applyChange(d, { kind: 'setRefresh', id: 'a', refresh: { ...refresh, argv: [...refresh.argv] } }, cell, 2));
    d = ok(applyChange(d, { kind: 'pauseRefresh', id: 'a', paused: true }, user, 3));
    d = ok(applyChange(d, { kind: 'setRefresh', id: 'a', refresh: null }, cell, 4));
    for (const key of ['refresh', 'refreshPaused', 'failures', 'lastRefresh']) expect(d.cards[0]).not.toHaveProperty(key);
    const late = applyChange(d, { kind: 'refreshResult', id: 'a', at: 5, result: { ok: true, body: stat } }, runner, 5);
    expect(late.ok ? null : late.refusal.code).toBe('refresh');
  });
});

describe('decodeDashboard', () => {
  it('drops invalid items and keeps valid ones', () => {
    const d = decodeDashboard({ version: 1, revision: 4, cards: [{ id: 'a' }, ok(add(emptyDashboard(), 'b')).cards[0]], pages: 'x' });
    expect(d.cards.map((c) => c.id)).toEqual(['b']);
    expect(d.pages).toEqual([]);
    expect(d.revision).toBe(4);
  });
  it('marks a newer version read-only and refuses changes to it', () => {
    const d = decodeDashboard({ version: 2, revision: 1, cards: [], pages: [] });
    expect(d.readOnly).toBe(true);
    const r = add(d, 'a');
    expect(r.ok ? null : r.refusal.code).toBe('readOnly');
  });
  it('has the spec spans', () => {
    expect(CARD_SPANS).toEqual({ small: { cols: 1, rows: 1 }, wide: { cols: 2, rows: 1 }, tall: { cols: 1, rows: 2 }, large: { cols: 2, rows: 2 }, full: { cols: 4, rows: 2 }, fullTall: { cols: 4, rows: 4 } });
  });
});
