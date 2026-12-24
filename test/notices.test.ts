// @vitest-environment jsdom
// The notices of the backend in a window (src/renderer/src/notices.ts; the host half is AppContext::app_notice), with the real
// toasts.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/errorReport', () => ({ reportError: vi.fn() }));

// The renderer is not part of the node tsconfig: loaded through a variable, so tsc does not follow the import.
const base = '../src/renderer/src/';
let waiting: (string | { text: string; savedData?: boolean })[] = [];
let signal = new Map<string, (arg?: unknown) => void>();
const takeNotices = vi.fn(async (max: number) => waiting.splice(0, max).map((notice) => (typeof notice === 'string' ? { text: notice } : notice)));
const openDataFolder = vi.fn();
const on = vi.fn((channel: string, cb: () => void) => { signal.set(channel, cb); return () => undefined; });
const settle = () => vi.advanceTimersByTimeAsync(0);

type Row = { text: string; tone: string; action?: { label: string | ((tr: (key: string) => string) => string); onClick(): void }; sticky?: boolean; id: number };
type Page = { sticky(): Row | undefined; close(): void; initNotices(): void; showNotices(): void; rows(): string[]; seen: Set<string>; toast(text: string): void };

/** A page of its own: the modules start over. `seen` are the texts that stood on the screen. */
async function page(): Promise<Page> {
  vi.resetModules();
  signal = new Map();
  const ui = await import(/* @vite-ignore */ `${base}ui/Toast`);
  const notices = await import(/* @vite-ignore */ `${base}notices`);
  const seen = new Set<string>();
  const rows = () => ui.toastRows().map((r: { text: string }) => r.text) as string[];
  // As React draws: after the changes of one tick, so a toast that comes and goes in it is never seen.
  ui.subscribeToasts(() => setTimeout(() => rows().forEach((text) => seen.add(text)), 0));
  const sticky = () => ui.toastRows().find((r: Row) => r.sticky);
  return { ...notices, sticky, close: () => ui.dismissToast(sticky().id), rows, seen, toast: (text) => ui.toast({ tone: 'neutral', text }) };
}

describe('notices of the backend', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    waiting = [];
    for (const mock of [takeNotices, on]) mock.mockClear();
    vi.stubGlobal('mc', { on, takeNotices, openDataFolder });
  });
  afterEach(() => vi.useRealTimers());

  it('shows what came before the page listened, then what comes later, each once', async () => {
    waiting = ['before'];
    const { initNotices, showNotices, rows } = await page();
    initNotices();
    initNotices(); // a retried start
    expect(on.mock.calls.map(([channel]) => channel).filter((channel) => channel === 'app:notice')).toHaveLength(1);
    await settle();
    expect(rows()).toEqual(['before']);
    waiting.push('later');
    signal.get('app:notice')!();
    showNotices();
    await settle();
    expect(rows()).toEqual(['before', 'later']);
  });

  it('a burst is shown to the end, with room for the other toasts of the app', async () => {
    const texts = ['a', 'b', 'c', 'd', 'e'];
    waiting = [...texts];
    const { initNotices, rows, seen, toast } = await page();
    initNotices();
    await settle();
    expect(rows()).toEqual(['a', 'b']);
    toast('of the app');
    await vi.advanceTimersByTimeAsync(7900);
    expect(rows()).toEqual(['a', 'b']); // long enough to read them
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(8100);
    expect([...seen].filter((text) => texts.includes(text))).toEqual(texts);
    expect(rows()).toEqual([]);
    // Nothing waits: the toasts of the app cost no question to the backend.
    const asked = takeNotices.mock.calls.length;
    toast('later');
    await settle();
    expect(takeNotices).toHaveBeenCalledTimes(asked);
  });

  it('a reloaded page shows only what came since and what the old one had no room for', async () => {
    waiting = ['a', 'b', 'c'];
    (await page()).initNotices();
    await settle();
    waiting.push('while it reloaded');
    const { initNotices, rows } = await page();
    initNotices();
    await settle();
    expect(rows()).toEqual(['c', 'while it reloaded']);
  });

  it('one about damaged saved data stays until it is closed, one at a time, and opens the data folder', async () => {
    waiting = [{ text: 'state', savedData: true }, { text: 'threads', savedData: true }, 'a', 'b', 'c'];
    const { initNotices, rows, seen, sticky, close, toast } = await page();
    initNotices();
    await settle();
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(8100);
    expect([...seen]).toEqual(expect.arrayContaining(['a', 'b', 'c']));
    expect(rows()).toEqual(['state']);
    expect(sticky()!.tone).toBe('warning');
    for (const text of ['x', 'y', 'z']) toast(text);
    expect(rows()).toEqual(['state', 'y', 'z']);
    // Named when it is drawn: the notice comes before the language of the user is loaded.
    const { label } = sticky()!.action!;
    expect(typeof label === 'function' && label((key) => `de: ${key}`)).toBe('de: Otwórz folder danych');
    sticky()!.action!.onClick();
    expect(openDataFolder).toHaveBeenCalledOnce();
    close();
    await settle();
    expect(sticky()!.text).toBe('threads');
    close();
    await settle();
    expect(sticky()).toBeUndefined();
  });

  it('waits while nobody sees the window', async () => {
    const { initNotices, rows } = await page();
    initNotices();
    await settle();
    signal.get('window:shown')!(false);
    waiting.push('hidden');
    signal.get('app:notice')!();
    await settle();
    expect(rows()).toEqual([]);
    signal.get('window:shown')!(true);
    await settle();
    expect(rows()).toEqual(['hidden']);
  });

  it('starts before the state arrives, so before any cell, in a detached window too', () => {
    const app = readFileSync('src/renderer/src/App.tsx', 'utf8');
    const early = app.slice(app.indexOf('function listenEarly'), app.indexOf('/** One step of the start after'));
    expect(early).toContain('initNotices();');
    const detached = readFileSync('src/renderer/src/components/DetachedApp.tsx', 'utf8');
    const boot = detached.slice(detached.indexOf('async function boot()'));
    expect(boot.indexOf('initNotices();')).toBeGreaterThan(0);
    expect(boot.indexOf('initNotices();')).toBeLessThan(boot.indexOf('loadSnapshot()'));
  });
});
