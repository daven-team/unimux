// @vitest-environment jsdom
// The list of the agents that a command from outside wakes (1.3.0, plan 10).
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Wait } from '../src/shared/routines';
import { translate } from '../src/shared/i18n';
import { axeViolations, mount, type Mounted } from './helpers/dom';

vi.mock('../src/renderer/src/terminals/TerminalManager', () => ({
  terminals: new Proxy({}, { get: () => () => ({ cols: 80, rows: 24 }) }),
}));

const list = vi.fn<() => Promise<Wait[]>>();
const close = vi.fn<(id: string) => Promise<{ ok: boolean }>>();
let changed: () => void = () => undefined;
const off = vi.fn();
const mc: Record<string, unknown> = {
  platform: 'win32',
  waits: { list, close },
  chat: { list: async () => [{ id: 't1', title: 'Release', agentRef: 'builtin:claude', provider: 'claude', updatedAt: 0 }] },
  applyStateEdit: () => new Promise(() => undefined),
  loadSnapshot: () => new Promise(() => undefined),
  on: (channel: string, cb: () => void) => {
    if (channel !== 'waits:changed') return () => undefined;
    changed = cb;
    return off;
  },
};
const wait = (id: string, more: Partial<Wait> = {}): Wait => ({
  id, name: id, status: 'open', projectId: 'p', createdAt: 0, timeoutAt: 60_000, owner: { kind: 'cell', cellId: 'gone' }, ...more,
});
const en = (key: string) => translate('en', key as never);

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let WaitsList: any; let toasts: any; let h: any;
beforeAll(async () => {
  vi.stubGlobal('mc', mc);
  const load = (path: string) => import(/* @vite-ignore */ base + path);
  [{ WaitsList }, toasts] = await Promise.all([load('routines/WaitsList'), load('ui/Toast')]);
  h = (await import('react')).createElement;
}, 60000);

let mounted: Mounted | null = null;
beforeEach(() => { list.mockReset(); close.mockReset().mockResolvedValue({ ok: true }); off.mockReset(); });
afterEach(async () => { await mounted?.unmount(); mounted = null; toasts.clearToasts(); });

const show = async (waits: Wait[], props: object = {}) => {
  list.mockResolvedValue(waits);
  mounted = await mount(h(WaitsList, props));
};
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="wait-row-"]')];
const names = () => rows().map((row) => row.dataset.testid!.slice('wait-row-'.length));

describe('waits list', () => {
  it('shows the open waits of the project with who waits, and closes one', async () => {
    await show([
      wait('ci', { owner: { kind: 'thread', threadId: 't1' } }), wait('done', { status: 'notified' }), wait('other', { projectId: 'q' }),
    ], { projectId: 'p' });
    expect(names()).toEqual(['ci']);
    expect(rows()[0].textContent).toContain('Release');
    expect(rows()[0].textContent).toContain('Until ');
    expect(await axeViolations(mounted!.container)).toEqual([]);
    const button = rows()[0].querySelector('button')!;
    expect(button.textContent).toBe(en('Zamknij'));
    await act(async () => { button.click(); });
    expect(close).toHaveBeenCalledWith('ci');
  });

  it('follows the changes and stops with the page', async () => {
    await show([wait('a'), wait('b', { projectId: 'q' })]);
    expect(names()).toEqual(['a', 'b']);
    list.mockResolvedValue([]);
    await act(async () => { changed(); });
    expect(names()).toEqual([]);
    expect(document.querySelector('[data-testid="waits-list"]')!.textContent).toBe('No agent is waiting for an event');
    await mounted!.unmount();
    mounted = null;
    expect(off).toHaveBeenCalledOnce();
  });
});
