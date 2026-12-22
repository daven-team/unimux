import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMcApi } from '../src/renderer/src/bridge/mcApi';

const mc = { platform: 'win32', chat: { stopAgentStarted: async () => 0 } };
const setBridge = (stopAgentStarted: () => Promise<number>) => { mc.chat.stopAgentStarted = stopAgentStarted; };
// A plain variable: the .tsx modules are not part of the typecheck of the tests.
const src: string = '../src/renderer/src/';
let stopAllAgents: (confirm: (o: { tone?: string }) => Promise<boolean>) => Promise<number | null>;
let toasts: { clearToasts(): void; toastRows(): Array<{ tone: string; text: string }> };

describe('stop all agents', () => {
  beforeAll(async () => {
    // The store asks for the platform while it loads.
    vi.stubGlobal('window', { mc });
    ({ stopAllAgents } = await import(/* @vite-ignore */ src + 'routines/StopAllAgents'));
    toasts = await import(/* @vite-ignore */ src + 'ui/Toast');
  });
  afterEach(() => toasts.clearToasts());
  afterAll(() => { vi.unstubAllGlobals(); });

  it('asks first and does nothing on no', async () => {
    const stop = vi.fn(async () => 1);
    setBridge(stop);
    const confirm = vi.fn(async (_options: { tone?: string }) => false);
    expect(await stopAllAgents(confirm)).toBeNull();
    expect(confirm.mock.calls[0]![0].tone).toBe('danger');
    expect(stop).not.toHaveBeenCalled();
    expect(toasts.toastRows()).toEqual([]);
  });

  it('stops and answers the count', async () => {
    setBridge(async () => 3);
    expect(await stopAllAgents(async () => true)).toBe(3);
    expect(toasts.toastRows().map((t) => [t.tone, t.text])).toEqual([['neutral', expect.stringContaining('3')]]);
  });

  it('says when it failed', async () => {
    setBridge(async () => { throw new Error('gone'); });
    expect(await stopAllAgents(async () => true)).toBeNull();
    expect(toasts.toastRows().map((t) => [t.tone, t.text])).toEqual([['danger', expect.stringContaining('gone')]]);
  });

  it('starts to be busy only after a yes', async () => {
    setBridge(async () => 1);
    const onStop = vi.fn();
    const stop = stopAllAgents as (confirm: () => Promise<boolean>, onStop: () => void) => Promise<number | null>;
    await stop(async () => { expect(onStop).not.toHaveBeenCalled(); return false; }, onStop);
    expect(onStop).not.toHaveBeenCalled();
    await stop(async () => true, onStop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('goes over chat:stopAll', async () => {
    const calls: unknown[][] = [];
    const api = createMcApi({ invoke: async (...args: unknown[]) => { calls.push(args); return 2; }, send: () => {}, on: () => () => {} } as never);
    expect(await api.chat.stopAgentStarted()).toBe(2);
    expect(calls).toEqual([['chat:stopAll']]);
  });
});
