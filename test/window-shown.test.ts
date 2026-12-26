// Whether anybody sees the window, from the first moment of the page: a start with the system has none, a page that loads again
// starts with the words of the first one, and what is said while it asks counts more than the answer.
import { beforeEach, describe, expect, it, vi } from 'vitest';

let tell: (shown: boolean) => void;
let answer: (shown: boolean) => void;
const root = { dataset: {} as Record<string, string> };

async function page(boot: object | undefined) {
  vi.resetModules();
  root.dataset = {};
  vi.stubGlobal('document', { documentElement: root, visibilityState: 'visible' });
  vi.stubGlobal('window', {
    __MC_BOOT__: boot,
    mc: {
      on: (_: string, cb: (shown: boolean) => void) => { tell = cb; return () => undefined; },
      windowControls: { isShown: () => new Promise<boolean>((resolve) => { answer = resolve; }) },
    },
  });
  // The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the import.
  const path = '../src/renderer/src/windowShown';
  return await import(/* @vite-ignore */ path) as {
    isWindowShown(): boolean; whenFirstShown(run: () => void): void; onWindowShown(listener: (shown: boolean) => void): () => void;
  };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => vi.unstubAllGlobals());

describe('window shown', () => {
  it('starts as not shown after a start with the system, and what waits for the window runs once it comes up', async () => {
    const shown = await page({ shown: false });
    const ran: string[] = [];
    shown.whenFirstShown(() => ran.push('first'));
    expect([shown.isWindowShown(), root.dataset.windowShown, ran.length]).toEqual([false, 'false', 0]);
    answer(false);
    await settled();
    expect(ran).toEqual([]);
    tell(true);
    expect([shown.isWindowShown(), root.dataset.windowShown]).toEqual([true, 'true']);
    expect(ran).toEqual(['first']);
    // Back in the background: whoever has seen the window once keeps what runs in it.
    tell(false);
    shown.whenFirstShown(() => ran.push('later'));
    tell(true);
    expect(ran).toEqual(['first', 'later']);
  });

  it('is shown without boot values, and asks what it did not hear', async () => {
    const shown = await page(undefined);
    expect(shown.isWindowShown()).toBe(true);
    answer(false);
    await settled();
    expect(shown.isWindowShown()).toBe(false);
  });

  it('believes what it hears more than an older answer', async () => {
    const shown = await page({ shown: false });
    shown.isWindowShown();
    tell(true);
    answer(false);
    await settled();
    expect(shown.isWindowShown()).toBe(true);
  });
});
