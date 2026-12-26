// When a limit is over and how that is written: the same for the lists (shared/limitReset.ts) and the island (desk/limits.rs).
import { describe, expect, it } from 'vitest';
import fixture from './fixtures/limit-reset.json';
import type { Language } from '../src/shared/languages';
import { limitResetAt, limitTimeParts } from '../src/shared/limitReset';
import type { LimitWindow } from '../src/shared/usage';

describe('the end of a limit', () => {
  it.each(fixture.resets)('$name', ({ windows, model, at }) => {
    expect(limitResetAt(windows as LimitWindow[], fixture.now, model)).toBe(at);
  });

  it.each(Object.entries(fixture.days))('names another day in %s', (language, { today, later }) => {
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
    const text = (ms: number) => {
      const { day, time } = limitTimeParts(ms, at(26, 12), language as Language);
      return [day, time].filter(Boolean).join(', ');
    };
    expect([text(at(26, 13)), text(at(31, 13))]).toEqual([today, later]);
  });
});
