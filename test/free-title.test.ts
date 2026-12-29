import { describe, expect, it } from 'vitest';
import { freeTitle } from '../src/shared/freeTitle';

describe('a free title', () => {
  it('is the title itself, else the next number behind it', () => {
    expect([freeTitle('A', []), freeTitle('A', ['A']), freeTitle('A', ['A', 'A (2)'])]).toEqual(['A', 'A (2)', 'A (3)']);
  });

  it('counts on from a copy, and keeps the number when the room is short', () => {
    expect(freeTitle('A (2)', ['A', 'A (2)'])).toBe('A (3)');
    expect(freeTitle('abcdefgh', ['abcdefgh'], 8)).toBe('abcd (2)');
  });
});
