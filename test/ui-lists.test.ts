// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, mount, press } from './helpers/dom';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
const uiBase = '../src/renderer/src/ui/';
let ui: any; let h: any;
beforeAll(async () => { vi.stubGlobal('mc', { platform: 'win32' }); ui = await import(/* @vite-ignore */ `${uiBase}index`); h = (await import('react')).createElement; });

describe('lists', () => {
  it('Item: the whole row clicks, actions do not', async () => {
    const onClick = vi.fn(); const act = vi.fn();
    const { container } = await mount(h(ui.PanelList, { ariaLabel: 'Projekty', role: 'listbox' },
      h(ui.Item, { title: 'Atlas', description: 'D:/atlas', selected: true, onClick, actions: h(ui.IconButton, { icon: 'close', label: 'Zamknij', onClick: act }) })));
    const row = container.querySelector('[role="option"]') as HTMLElement;
    expect(row.getAttribute('aria-selected')).toBe('true');
    (row.querySelector('.ui-item-description') as HTMLElement).click();
    (container.querySelector('button[aria-label="Zamknij"]') as HTMLButtonElement).click();
    await press(row, 'Enter');
    expect([onClick.mock.calls.length, act.mock.calls.length]).toEqual([2, 1]);
    expect(await axeViolations(container)).toEqual([]);
  });
  it('a listbox keeps one tab stop that follows the arrows; list rows carry aria-current and keep their actions', async () => {
    const onClick = vi.fn(); const act = vi.fn();
    const box = await mount(h(ui.PanelList, { ariaLabel: 'Projekty', role: 'listbox' },
      h(ui.Item, { title: 'A', onClick }), h(ui.Item, { title: 'B', selected: true, onClick, actions: h(ui.IconButton, { icon: 'close', label: 'Zamknij' }) }), h(ui.Item, { title: 'C', onClick })));
    const opts = [...box.container.querySelectorAll('[role="option"]')] as HTMLElement[];
    expect(opts.map((o) => o.tabIndex)).toEqual([-1, 0, -1]);
    expect((box.container.querySelector('button[aria-label="Zamknij"]') as HTMLButtonElement).tabIndex).toBe(-1);
    opts[1].focus();
    await press(opts[1], 'ArrowDown');
    expect([document.activeElement, opts.map((o) => o.tabIndex)]).toEqual([opts[2], [-1, -1, 0]]);
    await press(opts[2], 'Home');
    expect(document.activeElement).toBe(opts[0]);
    await box.unmount();
    const list = await mount(h(ui.PanelList, { ariaLabel: 'Lista' },
      h(ui.Item, { title: 'A', selected: true, onClick, actions: h(ui.IconButton, { icon: 'close', label: 'Zamknij', onClick: act }) })));
    const item = list.container.querySelector('[role="listitem"]') as HTMLElement;
    expect([item.getAttribute('aria-current'), item.tabIndex]).toEqual(['true', 0]);
    const button = list.container.querySelector('button[aria-label="Zamknij"]') as HTMLButtonElement;
    await press(button, 'Enter');
    expect([onClick.mock.calls.length, button.tabIndex]).toEqual([0, 0]);
    expect(await axeViolations(list.container)).toEqual([]);
  });
  it('Tabs move with arrows', async () => {
    const onChange = vi.fn();
    const { container } = await mount(h(ui.Tabs, { value: 'a', onChange, ariaLabel: 'Widok', tabs: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', badge: '3' }] }));
    await press(container.querySelector('[role="tab"][aria-selected="true"]')!, 'ArrowRight');
    expect(onChange).toHaveBeenLastCalledWith('b');
    expect(await axeViolations(container)).toEqual([]);
  });
});
