// The portions of a very long text of the user (LongText.tsx).
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/i18n', () => ({ useI18n: () => ({ tr: (key: string) => key }) }));
const { portionsOf } = await import(/* @vite-ignore */ `${'../src/renderer/src/'}agent/cards/LongText`) as { portionsOf(text: string): string[] };
const lines = (count: number, line = 'a line'): string => Array.from({ length: count }, (_, i) => `${line} ${i}`).join('\n');

describe('the portions of a long text', () => {
  it('are whole lines, and all of the text together', () => {
    for (const text of [lines(5000), lines(900, 'x'.repeat(300)), `${lines(1000)}\n\n\n${'z'.repeat(100_000)}\nend`]) {
      const portions = portionsOf(text);
      expect(portions.length).toBeGreaterThan(1);
      expect(portions.join('\n')).toBe(text);
      expect(portions.every((portion) => portion.split('\n').length <= 440)).toBe(true);
    }
  });
  it('are one for a text that is not that long, or only a little longer', () => {
    for (const text of ['', 'word', '\n', lines(399), lines(420), 'z'.repeat(200_000)]) expect(portionsOf(text)).toEqual([text]);
  });
});
