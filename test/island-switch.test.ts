// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Behaviour } from '../src/shared/desk';

const toast = vi.fn();
const path = '../src/renderer/src/shell/islandSwitch';
const load = (): Promise<{ toggleIsland(): Promise<void>; followIsland(): void; islandLabel(): string }> => import(/* @vite-ignore */ path);
vi.mock('../src/renderer/src/store', () => ({ toast }));
vi.mock('../src/renderer/src/features', () => ({ featureOn: () => true }));
vi.mock('../src/renderer/src/i18n', () => ({ tr: (key: string) => key }));

describe('the switch of the island in the menu and the palette', () => {
  let now: Behaviour;
  let changed: (behaviour: Behaviour) => void;
  const set = vi.fn(async (_: object) => now);
  beforeEach(() => {
    vi.resetModules();
    toast.mockClear();
    set.mockClear();
    vi.stubGlobal('mc', { behaviour: { get: async () => now, set }, on: (_: string, hear: typeof changed) => { changed = hear; } });
  });

  it.each([
    ['there', {}, { on: false }],
    ['back after the time it was hidden for', { island: { hiddenUntil: 5 } }, { on: false }],
    ['off', { island: { on: false } }, { on: null, hiddenUntil: null }],
    ['hidden until tomorrow', { island: { hiddenUntil: Date.now() + 60_000 } }, { on: null, hiddenUntil: null }],
  ] as [string, Behaviour, { on: false | null }][])('turns one that is %s, and is called what it does', async (_, before, island) => {
    now = before;
    const { toggleIsland, followIsland, islandLabel } = await load();
    followIsland();
    await vi.waitFor(() => expect(islandLabel()).toBe(island.on === false ? 'Wyłącz wyspę' : 'Włącz wyspę'));
    await toggleIsland();
    expect(set).toHaveBeenCalledWith({ island });
  });

  it('follows a change from elsewhere', async () => {
    now = {};
    const { followIsland, islandLabel } = await load();
    followIsland();
    changed({ island: { on: false } });
    expect(islandLabel()).toBe('Włącz wyspę');
  });

  it.each([
    [{ hasWorked: true }, { hasWorked: true, island: { on: false } }, 'Wyspa jest wyłączona. Włączysz ją w menu Widok.'],
    [{ island: { on: false } }, { hasWorked: true }, 'Wyspa jest włączona. Zobaczysz ją u góry ekranu, gdy miejsce będzie wolne.'],
    [{ island: { on: false } }, {}, 'Wyspa jest włączona. Pokaże się, gdy agent zacznie pracę.'],
  ] as [Behaviour, Behaviour, string][])('says what came of it', async (before, after, says) => {
    now = before;
    set.mockResolvedValueOnce(after);
    const { toggleIsland } = await load();
    await toggleIsland();
    expect(toast.mock.calls).toEqual([[says]]);
  });

  it('says when it could not', async () => {
    now = {};
    set.mockRejectedValueOnce(new Error('disk full'));
    const { toggleIsland } = await load();
    await toggleIsland();
    expect(toast).toHaveBeenCalledWith('Coś poszło nie tak', 'error');
  });
});
