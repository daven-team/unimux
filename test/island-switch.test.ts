// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Behaviour } from '../src/shared/desk';

const toast = vi.fn();
const path = '../src/renderer/src/shell/islandSwitch';
const load = (): Promise<{ toggleIsland(): Promise<void> }> => import(/* @vite-ignore */ path);
vi.mock('../src/renderer/src/store', () => ({ toast }));
vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true }));
vi.mock('../src/renderer/src/i18n', () => ({ tr: (key: string) => key }));

describe('the switch of the island in the menu and the palette', () => {
  let now: Behaviour;
  const set = vi.fn(async () => now);
  beforeEach(() => {
    toast.mockClear();
    set.mockClear();
    vi.stubGlobal('mc', { behaviour: { get: async () => now, set } });
  });

  it.each([
    ['there', {}, { on: false }],
    ['back after the time it was hidden for', { island: { hiddenUntil: 5 } }, { on: false }],
    ['off', { island: { on: false } }, { on: null, hiddenUntil: null }],
    ['hidden until tomorrow', { island: { hiddenUntil: Date.now() + 60_000 } }, { on: null, hiddenUntil: null }],
  ] as [string, Behaviour, object][])('turns one that is %s', async (_, before, island) => {
    now = before;
    const { toggleIsland } = await load();
    await toggleIsland();
    expect(set).toHaveBeenCalledWith({ island });
  });

  it('says when it could not', async () => {
    now = {};
    set.mockRejectedValueOnce(new Error('disk full'));
    const { toggleIsland } = await load();
    await toggleIsland();
    expect(toast).toHaveBeenCalledWith('Coś poszło nie tak', 'error');
  });
});
