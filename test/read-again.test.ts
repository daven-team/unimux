// The reads that follow a changing source: one at a time, and none is lost.
import { describe, expect, it } from 'vitest';
import { readAgain } from '../src/renderer/src/usage/readAgain';

function setup() {
  const reads: { answer: (value: number) => Promise<void>; fail: () => Promise<void> }[] = [];
  const shown: (number | 'failed')[] = [];
  const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  const reader = readAgain<number>(
    () => new Promise((resolve, reject) => {
      reads.push({ answer: (value) => { resolve(value); return settle(); }, fail: () => { reject(new Error('busy')); return settle(); } });
    }),
    (value) => { shown.push(value); },
    () => { shown.push('failed'); },
  );
  return { reads, shown, reader };
}

describe('readAgain', () => {
  it('reads at once, and one at a time: many wishes make one more read', async () => {
    const { reads, shown, reader } = setup();
    expect(reads).toHaveLength(1);
    for (let i = 0; i < 3; i++) reader.again();
    expect(reads).toHaveLength(1);
    await reads[0].answer(1);
    expect([shown, reads.length]).toEqual([[1], 2]);
    await reads[1].answer(2);
    expect([shown, reads.length]).toEqual([[1, 2], 2]);
    reader.again();
    expect(reads).toHaveLength(3);
  });
  it('a failed read still lets the wished one run', async () => {
    const { reads, shown, reader } = setup();
    reader.again();
    await reads[0].fail();
    expect(reads).toHaveLength(2);
    await reads[1].answer(2);
    expect(shown).toEqual(['failed', 2]);
  });
  it('shows and reads nothing once it is stopped', async () => {
    const { reads, shown, reader } = setup();
    reader.again();
    reader.stop();
    await reads[0].answer(1);
    reader.again();
    expect([shown, reads.length]).toEqual([[], 1]);
    const other = setup();
    other.reader.stop();
    await other.reads[0].fail();
    expect(other.shown).toEqual([]);
  });
});
