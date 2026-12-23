// The notices of the backend in the main window (src/renderer/src/notices.ts; the host half is AppContext::app_notice).
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.fn();
vi.mock('../src/renderer/src/store', () => ({ toast }));
vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));

// The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the import.
const modulePath = '../src/renderer/src/notices';
let waiting: string[] = [];
let signal: (() => void)[] = [];
const takeNotices = vi.fn(async () => waiting.splice(0));
const on = vi.fn((_channel: string, cb: () => void) => { signal.push(cb); return () => undefined; });
const settle = () => new Promise((r) => setTimeout(r, 0));
const shown = () => toast.mock.calls.map(([text]) => text as string);

/** A page of its own: the module starts over. */
async function page(): Promise<{ initNotices(): void; showNotices(): void }> {
  vi.resetModules();
  signal = [];
  return import(/* @vite-ignore */ modulePath);
}

describe('notices of the backend', () => {
  beforeEach(() => {
    waiting = [];
    for (const mock of [toast, takeNotices, on]) mock.mockClear();
    vi.stubGlobal('window', { mc: { on, takeNotices } });
  });

  it('shows what came before the page listened, then what comes later, each once', async () => {
    waiting = ['before'];
    const { initNotices, showNotices } = await page();
    initNotices();
    initNotices(); // a retried start
    expect(on.mock.invocationCallOrder[0]).toBeLessThan(takeNotices.mock.invocationCallOrder[0]!);
    await settle();
    expect(shown()).toEqual(['before']);
    waiting.push('later');
    expect(signal).toHaveLength(1);
    signal.forEach((cb) => cb());
    showNotices();
    await settle();
    expect(shown()).toEqual(['before', 'later']);
  });

  it('a reloaded page shows only what came since', async () => {
    waiting = ['old'];
    (await page()).initNotices();
    await settle();
    waiting.push('while it reloaded');
    (await page()).initNotices();
    await settle();
    expect(shown()).toEqual(['old', 'while it reloaded']);
  });

  it('starts before the state arrives, so before any cell', () => {
    const app = readFileSync('src/renderer/src/App.tsx', 'utf8');
    const early = app.slice(app.indexOf('function listenEarly'), app.indexOf('/** One step of the start after'));
    expect(early).toContain('initNotices();');
  });
});
