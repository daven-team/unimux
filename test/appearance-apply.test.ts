import { describe, expect, it } from 'vitest';

describe('applyAppearance', () => {
  it('sets the gap, the grid padding and the density', async () => {
    const { applyAppearance } = await import(/* @vite-ignore */ '../src/renderer/src/appearance');
    const set: Record<string, string> = {};
    const root = { style: { setProperty: (n: string, v: string) => { set[n] = v; } }, dataset: {} as Record<string, string | undefined> };
    applyAppearance(root, { cellGap: 14, density: 'compact' });
    expect([set['--cell-gap'], set['--grid-padding'], root.dataset.density]).toEqual(['14px', '14px', 'compact']);
    applyAppearance(root, undefined);
    expect([set['--cell-gap'], root.dataset.density]).toEqual(['10px', 'comfortable']);
  });
});
