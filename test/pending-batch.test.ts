import { describe, expect, it } from 'vitest';
import { batchWith, NO_BATCH, paged, placeOf, type Batch } from '../src/renderer/src/agent/pendingBatch';

/** `ABq`: the requests A and B, which hold the agent up, and the open question q. */
const waiting = (ids: string) => [...ids].map((id) => ({ id, blocks: id === id.toUpperCase() }));
const start = (ids: string): Batch => batchWith(NO_BATCH, waiting(ids), false);
const then = (batch: Batch, ids: string, isAtShown = false): Batch => batchWith(batch, waiting(ids), isAtShown);
const show = (batch: Batch): string => {
  const place = placeOf(batch);
  return `${batch.shown}${place ? ` ${place.n}/${place.total}` : ''}`;
};

describe('the requests that wait, one at a time', () => {
  it('counts on with every answer and starts over when nothing waits', () => {
    let batch = start('ABC');
    const seen = [show(batch)];
    for (const left of ['BC', 'C', '', 'D']) seen.push(show(batch = then(batch, left)));
    expect(seen).toEqual(['A 1/3', 'B 2/3', 'C 3/3', 'null', 'D']);
  });

  it('goes around with the arrows, and comes back to the skipped ones after the last', () => {
    const batch = start('ABC');
    expect([show(paged(batch, 1)), show(paged(batch, -1)), show(paged(paged(batch, -1), 1))]).toEqual(['B 2/3', 'C 3/3', 'A 1/3']);
    const skipped = then(paged(batch, 1), 'AC');
    expect([show(skipped), show(then(skipped, 'A'))]).toEqual(['C 3/3', 'A 3/3']);
  });

  it('keeps what is on screen while others come or are settled elsewhere', () => {
    const second = paged(start('ABC'), 1);
    expect(show(then(second, 'BC'))).toBe('B 2/3');
    expect(show(then(second, 'AB'))).toBe('B 3/3');
    expect(show(then(second, 'ABCD'))).toBe('B 2/4');
    expect(show(then(second, 'ACD'))).toBe('C 3/4');
  });

  it('puts a request before an open question, and lets no old question count into a new batch', () => {
    const batch = start('qAB');
    expect(show(batch)).toBe('A 1/3');
    // Not the question, though it comes after B: A holds the agent up.
    expect(show(then(paged(batch, 1), 'qA'))).toBe('A 2/3');
    const alone = then(then(batch, 'qB'), 'q');
    expect(show(alone)).toBe('q 3/3');
    expect(show(then(alone, 'qC'))).toBe('C 1/2');
  });

  it('leaves an open question on screen when a request comes while the user is at it, or went to it', () => {
    expect(show(then(start('q'), 'qA', true))).toBe('q 2/2');
    expect(show(then(paged(start('qA'), 1), 'qAB'))).toBe('q 3/3');
  });
});
