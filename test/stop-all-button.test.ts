// @vitest-environment jsdom
// The button of the threads board that stops every agent an agent started: what it does while its question is open.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mount, type Mounted } from './helpers/dom';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const src: string = '../src/renderer/src/';
let h: any; let Fragment: any; let StopAllAgentsButton: any; let ConfirmHost: any;
let mounted: Mounted | null = null;
let finish: (count: number) => void = () => undefined;
const stopAgentStarted = vi.fn(() => new Promise<number>((resolve) => { finish = resolve; }));

beforeAll(async () => {
  vi.stubGlobal('mc', { platform: 'win32', chat: { stopAgentStarted } });
  ({ createElement: h, Fragment } = await import('react'));
  ({ StopAllAgentsButton } = await import(/* @vite-ignore */ `${src}routines/StopAllAgents`));
  ({ ConfirmHost } = await import(/* @vite-ignore */ `${src}ui/ConfirmDialog`));
}, 60000);
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const button = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
const click = (id: string) => act(async () => { button(id).click(); });

describe('the button that stops all agents', () => {
  it('has the focus again after a no and is busy only while it stops them', async () => {
    mounted = await mount(h(Fragment, null, h(StopAllAgentsButton), h(ConfirmHost)));
    const stop = button('stop-all-agents');
    stop.focus();
    await click('stop-all-agents');
    expect([stop.disabled, stop.getAttribute('aria-busy')]).toEqual([false, null]);
    await click('confirm-cancel');
    expect(document.activeElement).toBe(stop);
    expect(stopAgentStarted).not.toHaveBeenCalled();

    await click('stop-all-agents');
    await click('confirm-ok');
    expect([stop.disabled, stop.getAttribute('aria-busy')]).toEqual([true, 'true']);
    await act(async () => { finish(2); });
    expect(stop.disabled).toBe(false);
  });
});
