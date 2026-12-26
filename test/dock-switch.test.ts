// @vitest-environment jsdom
// The switch of the dock in the View menu and in the palette (src/renderer/src/shell/dockSwitch.ts).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Behaviour } from '../src/shared/desk';

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ base + path);
let behaviour: Behaviour = {};
let flags = { agentMode: true, desk: true };
const set = vi.fn(async () => behaviour);

let dock: { toggleDock(): Promise<void> };
let menuItems: (id: 'view') => { id?: string; label?: string; onSelect?(): void }[];
let loadFeatures: () => Promise<void>;

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', features: async () => flags, on: () => () => undefined, behaviour: { get: async () => behaviour, set } } });
  ({ loadFeatures } = await load('features'));
  dock = await load('shell/dockSwitch');
  ({ menuItems } = await load('appMenu'));
}, 120_000);
beforeEach(() => set.mockClear());

async function row(next: Partial<typeof flags> = {}) {
  flags = { agentMode: true, desk: true, ...next };
  await loadFeatures();
  return menuItems('view').find(({ id }) => id === 'dock');
}

describe('the switch of the dock', () => {
  it('stands in the View menu where the note of the hidden dock says it is', async () => {
    const item = (await row())!;
    expect(item.label).toBe('Show or hide the agent dock');
    behaviour = { dockNoticeSeen: true };
    item.onSelect!();
    await vi.waitFor(() => expect(set).toHaveBeenCalledWith({ dock: { on: false } }));
  });

  it('is only where a dock can be', async () => {
    for (const off of [{ desk: false }, { agentMode: false }]) expect(await row(off)).toBeUndefined();
  });

  it('shows a hidden one, and one that still waits for its first time', async () => {
    behaviour = { dock: { on: false }, dockNoticeSeen: true };
    await dock.toggleDock();
    behaviour = {};
    await dock.toggleDock();
    expect(set.mock.calls).toEqual([[{ dock: { on: null } }], [{ dockNoticeSeen: true }]]);
  });
});
