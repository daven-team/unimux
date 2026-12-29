// @vitest-environment jsdom
// The theme on the screen as code sees it (theme/theme.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentTheme, onThemeChange } from '../src/renderer/src/theme/theme';

afterEach(() => vi.unstubAllGlobals());

describe('theme', () => {
  it('is the scheme of the page and tells its changes until it is stopped', () => {
    let isLight = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({
      get matches() { return isLight; },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    }));
    const seen: string[] = [];
    const stop = onThemeChange(() => seen.push(currentTheme()));
    expect(currentTheme()).toBe('dark');
    isLight = true;
    for (const l of listeners) l();
    stop();
    expect(seen).toEqual(['light']);
    expect(listeners.size).toBe(0);
  });

  it('is dark where a page cannot say', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(currentTheme()).toBe('dark');
    expect(() => onThemeChange(() => undefined)()).not.toThrow();
  });
});
