// @vitest-environment jsdom
// The command palette and the tab switcher as top-anchored dialogs (1.3.0): the keyboard behaves as it did before them.
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press, typeInto, type Mounted } from './helpers/dom';

// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const base = '../src/renderer/src/';
let h: any; let store: any; let switcher: any; let CommandPalette: any; let TabSwitcher: any;
const sendSnippet = vi.hoisted(() => vi.fn());
vi.mock('../src/renderer/src/actions', async (original) => ({ ...(await original<Record<string, unknown>>()), sendSnippet }));
let mounted: Mounted | null = null;

beforeAll(async () => {
  const answers: Record<string, unknown> = {
    platform: 'win32', on: () => () => undefined, listSessions: async () => [], getUsage: async () => ({ providers: [] }),
  };
  vi.stubGlobal('mc', new Proxy(answers, { get: (t, key) => (key in t ? t[key as string] : async () => undefined) }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  Element.prototype.scrollIntoView = () => undefined;
  h = (await import('react')).createElement;
  store = await import(/* @vite-ignore */ `${base}store`);
  switcher = await import(/* @vite-ignore */ `${base}tabSwitcher`);
  ({ CommandPalette } = await import(/* @vite-ignore */ `${base}components/CommandPalette`));
  ({ TabSwitcher } = await import(/* @vite-ignore */ `${base}components/TabSwitcher`));
}, 60000);

afterEach(async () => {
  await act(async () => { switcher.cancelTabSwitch(); store.setUi({ palette: false }); });
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
const selected = () => options().findIndex((o) => o.getAttribute('aria-selected') === 'true');

describe('command palette', () => {
  const open = async () => {
    mounted = await mount(h(CommandPalette));
    await act(async () => { store.setUi({ palette: true }); });
    return q('[data-testid="palette-input"]') as HTMLInputElement;
  };

  it('is a named dialog whose search field keeps the focus and names the highlighted row', async () => {
    const input = await open();
    const dialog = q('[data-testid="dialog-palette"]')!;
    expect([dialog.getAttribute('role'), dialog.getAttribute('aria-modal'), document.activeElement === input]).toEqual(['dialog', 'true', true]);
    expect(selected()).toBe(0);
    await press(input, 'ArrowUp');
    expect(selected()).toBe(0);
    await press(input, 'ArrowDown');
    await press(input, 'ArrowDown');
    expect(selected()).toBe(2);
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[2].id);
    await act(async () => { options()[1].focus(); });
    expect(document.activeElement).toBe(input);
    expect(await axeViolations(dialog)).toEqual([]);
  });

  it('one Esc closes it with a query typed in, and the key goes no further', async () => {
    const input = await open();
    const outside = vi.fn();
    document.body.addEventListener('keydown', outside);
    await typeInto(input, 'zzzzqq');
    expect(options()).toHaveLength(0);
    expect(q('.ui-empty-state')).not.toBeNull();
    await press(input, 'Escape');
    expect([store.getUi().palette, q('[data-testid="palette"]')]).toEqual([false, null]);
    expect(outside).not.toHaveBeenCalled();
    document.body.removeEventListener('keydown', outside);
  });

  it('Enter and a click run the row and pass Shift on', async () => {
    const snippet = { id: 'sn', name: 'Zzzsnippet', text: 'x' };
    await act(async () => { store.useStore.setState((st: any) => ({ s: { ...st.s, snippets: [snippet] } })); });
    const row = async () => { const input = await open(); await typeInto(input, 'zzzsnippet'); return input; };
    await press(await row(), 'Enter');
    await mounted!.unmount();
    await press(await row(), 'Enter', { shiftKey: true });
    await mounted!.unmount();
    await row();
    await act(async () => { options()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); });
    expect(sendSnippet.mock.calls.map((c) => [c[0].name, c[1]])).toEqual([['Zzzsnippet', 'focused'], ['Zzzsnippet', 'all'], ['Zzzsnippet', 'all']]);
    expect(store.getUi().palette).toBe(false);
  });
});

describe('tab switcher', () => {
  const show = async () => {
    mounted = await mount(h(TabSwitcher));
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    field.focus();
    await act(async () => { store.setUi({ settingsTabOpen: true }); switcher.useTabSwitcher.setState({ active: true, visible: true, order: ['settings', 'grid:gone'], index: 1 }); });
    return field;
  };

  it('is a named dialog with the chosen tab selected, and leaves the focus where it was', async () => {
    const field = await show();
    const dialog = q('[data-testid="dialog-tab-switcher"]')!;
    expect([dialog.getAttribute('role'), !!q('[data-testid="tab-switcher"]'), options().length, selected()]).toEqual(['dialog', true, 2, 1]);
    expect(document.activeElement).toBe(field);
    expect(await axeViolations(dialog)).toEqual([]);
    await press(field, 'Escape');
    expect([switcher.useTabSwitcher.getState().active, q('[data-testid="tab-switcher"]')]).toEqual([false, null]);
    expect(document.activeElement).toBe(field);
  });
});
