// @vitest-environment jsdom
// The switch of the dock in the View menu and in the palette (src/renderer/src/shell/dockSwitch.ts).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const base = '../src/renderer/src/';
const load = (path: string) => import(/* @vite-ignore */ base + path);
let flags = { agentMode: true, desk: true };
const toggleDock = vi.fn(async () => 'shown');
const set = vi.fn();

let menuItems: (id: 'view') => { id?: string; label?: string; onSelect?(): void }[];
let loadFeatures: () => Promise<void>;
let toastRows: () => readonly { text: unknown }[];

beforeAll(async () => {
  Object.assign(window, { mc: { platform: 'win32', features: async () => flags, on: () => () => undefined, desk: { toggleDock }, behaviour: { set } } });
  ({ loadFeatures } = await load('features'));
  ({ toastRows } = await load('ui/Toast'));
  ({ menuItems } = await load('appMenu'));
}, 120_000);
beforeEach(() => { toggleDock.mockClear(); });

async function row(next: Partial<typeof flags> = {}) {
  flags = { agentMode: true, desk: true, ...next };
  await loadFeatures();
  return menuItems('view').find(({ id }) => id === 'dock');
}
const said = () => toastRows().map(({ text }) => text);

describe('the switch of the dock', () => {
  it('stands in the View menu where the note of the hidden dock says it is, and asks Rust, which knows whether there is one', async () => {
    const item = (await row())!;
    expect(item.label).toBe('Show or hide the agent dock');
    for (const answer of ['shown', 'hidden']) {
      toggleDock.mockResolvedValueOnce(answer);
      item.onSelect!();
    }
    await vi.waitFor(() => expect(toggleDock).toHaveBeenCalledTimes(2));
    await Promise.all(toggleDock.mock.results.map(({ value }) => value));
    expect([said(), set.mock.calls]).toEqual([[], []]);
  });

  it('is only where a dock can be', async () => {
    for (const off of [{ desk: false }, { agentMode: false }]) expect(await row(off)).toBeUndefined();
  });

  it('says when the dock comes while there is nobody to show in it', async () => {
    toggleDock.mockResolvedValueOnce('noChats');
    (await row())!.onSelect!();
    await vi.waitFor(() => expect(said()).toEqual(['The dock appears with your first chat']));
    expect(set).not.toHaveBeenCalled();
  });
});
